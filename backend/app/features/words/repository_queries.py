from __future__ import annotations

from sqlalchemy import case, func, select
from sqlalchemy.orm import joinedload, selectinload

from app.features.topics.model import Topic
from app.features.words.model import (
    PartsOfSpeech,
    Word,
    WordExample,
    WordTranslation,
    WordVerbForm,
    word_topics,
)
from app.features.words.pinyin import SEPARATORS, TONES, pinyin_key


def with_word_details(stmt, *, join_scalars: bool = False):
    # Mutating callers also use this loader with FOR UPDATE. Keep their scalar
    # loads separate so PostgreSQL never tries to lock nullable joined rows.
    scalar_loader = joinedload if join_scalars else selectinload
    return stmt.options(
        scalar_loader(Word.part_of_speech),
        selectinload(Word.topics),
        scalar_loader(Word.verb_form),
        selectinload(Word.translation_items),
        selectinload(Word.example_items),
        selectinload(Word.synonym_items),
        selectinload(Word.antonym_items),
        selectinload(Word.collocation_items),
        selectinload(Word.confusable_items),
    )


def with_word_content_details(stmt):
    return stmt.options(
        selectinload(Word.translation_items),
        selectinload(Word.example_items),
    )


def active_words_stmt():
    return select(Word).where(Word.deleted_at.is_(None))


def has_any_topic(topic_ids: list[int]):
    word_ids = (
        select(word_topics.c.word_id)
        .join(Topic, Topic.id == word_topics.c.topic_id)
        .where(Topic.id.in_(topic_ids))
        .where(Topic.deleted_at.is_(None))
        .distinct()
    )
    return Word.id.in_(word_ids)


def _definition(target: str | None):
    return Word.explanation_groups["en"]["definition"].as_string() if target == "en" else Word.definition


def has_word_definition(target: str | None):
    return func.trim(func.coalesce(_definition(target), ""), " \t\r\n") != ""


def has_word_translation(target: str | None):
    readable = func.trim(WordTranslation.value, " \t\r\n") != ""
    if target is not None:
        readable = readable & (WordTranslation.language == target)
    return Word.translation_items.any(readable)


def readable_example_count():
    return (
        select(func.count())
        .where(WordExample.word_id == Word.id, func.trim(WordExample.value, " \t\r\n") != "")
        .scalar_subquery()
    )


def apply_word_search(stmt, search: str, target: str = "ru", *, include_pinyin: bool = False):
    escaped = search.replace("!", "!!").replace("%", "!%").replace("_", "!_")
    needle = f"%{escaped}%"
    definition = _definition(target)
    notes = Word.explanation_groups["en"]["notes"].as_string() if target == "en" else Word.notes
    matches = (
        Word.term.ilike(needle, escape="!")
        | definition.ilike(needle, escape="!")
        | Word.transliteration.ilike(needle, escape="!")
        | Word.pattern.ilike(needle, escape="!")
        | notes.ilike(needle, escape="!")
        | Word.id.in_(select(WordTranslation.word_id).where(WordTranslation.value.ilike(needle, escape="!"), WordTranslation.language == target))
        | Word.id.in_(select(WordExample.word_id).where(WordExample.value.ilike(needle, escape="!")))
        | Word.id.in_(select(WordVerbForm.word_id).where(
            WordVerbForm.past_simple.ilike(needle, escape="!") | WordVerbForm.past_participle.ilike(needle, escape="!")
        ))
    )
    key = pinyin_key(search)
    if include_pinyin and key and key.isascii() and key.isalpha():
        # SQL replace works on PostgreSQL and the local SQLite fallback.
        reading = func.lower(Word.transliteration)
        for source, replacement in TONES.items():
            reading = func.replace(reading, source, replacement)
        for separator in SEPARATORS:
            reading = func.replace(reading, separator, "")
        matches = matches | ((Word.language == "zh") & reading.like(f"%{key}%"))
    return stmt.where(matches)


def ordered_word_stmt(stmt, sort: str = "term-asc", then_sort: str | None = None):
    # Parked and unrated words stay behind the active learning levels.
    level = case((Word.knowledge_level == 5, 98), else_=func.coalesce(Word.knowledge_level, 99))
    descending_level = case(
        (Word.knowledge_level == 5, 98),
        (Word.knowledge_level.is_(None), 99),
        else_=5 - Word.knowledge_level,
    )
    cefr = case(
        {value: index for index, value in enumerate(("A1", "A2", "B1", "B2", "C1", "C2"), 1)},
        value=Word.cefr_level, else_=99,
    )
    orders = {
        "term-asc": [Word.term.asc()],
        "term-desc": [func.lower(Word.term).desc()],
        "level-asc": [level.asc()],
        "level-desc": [descending_level.asc()],
        "cefr-asc": [cefr.asc()],
        "cefr-desc": [case((Word.cefr_level.is_(None), 1), else_=0).asc(), cefr.desc()],
        "newest": [Word.created_at.desc()],
        "oldest": [Word.created_at.asc()],
    }
    secondary = then_sort if then_sort is not None else ("cefr-asc" if sort.startswith("level-") else "none")
    order = [*orders[sort], *(orders[secondary] if secondary != "none" else [])]
    return with_word_details(stmt, join_scalars=True).order_by(*order, func.lower(Word.term).asc(), Word.id.asc())


def apply_pos_filter(stmt, pos: str | list[str]):
    positions = [pos] if isinstance(pos, str) else pos
    return stmt.join(PartsOfSpeech, Word.part_of_speech_id == PartsOfSpeech.id).where(
        func.lower(PartsOfSpeech.name).in_([value.strip().lower() for value in positions])
    )


def apply_cefr_filter(stmt, cefr: str | list[str]):
    values = [cefr] if isinstance(cefr, str) else cefr
    return stmt.where(Word.cefr_level.in_([value.strip().upper() for value in values]))


def apply_level_filter(stmt, level: int | list[int]):
    return stmt.where(Word.knowledge_level.in_([level] if isinstance(level, int) else level))


def apply_completeness_filter(stmt, completeness: str, target: str = "ru"):
    has_definition = has_word_definition(target)
    has_pos = Word.part_of_speech_id.isnot(None)
    has_translations = has_word_translation(target)
    has_examples = readable_example_count() > 0
    if completeness == "complete":
        return stmt.where(has_definition & has_pos & has_translations & has_examples)
    return stmt.where(~(has_definition & has_pos & has_translations & has_examples))


def count_stmt(stmt):
    return select(func.count()).select_from(stmt.subquery())


def paginate_stmt(stmt, page: int, page_size: int):
    return stmt.offset((page - 1) * page_size).limit(page_size)
