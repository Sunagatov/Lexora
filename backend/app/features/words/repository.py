from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import bindparam, func, select
from sqlalchemy.orm import Session

from app.features.languages.catalog import learning_language, translation_language
from app.features.topics.model import Topic
from app.features.topics.rules import assert_topics_exist
from app.features.words.constants import (
    PROGRESS_SOURCE_MANUAL,
    PROGRESS_SOURCE_SMART_REVIEW,
    PROGRESS_SOURCE_STUDY_LIST,
)
from app.features.words.domain import (
    assert_no_duplicate_word as assert_no_duplicate_word,
)
from app.features.words.domain import (
    assert_word_restore_allowed as assert_word_restore_allowed,
)
from app.features.words.domain import (
    existing_normalized_terms as existing_normalized_terms,
)
from app.features.words.domain import (
    lock_word_identities,
)
from app.features.words.exceptions import WordRequiresTopicError
from app.features.words.model import (
    PartsOfSpeech,
    Word,
    WordAntonym,
    WordCollocation,
    WordConfusable,
    WordExample,
    WordSynonym,
    WordTranslation,
    WordVerbForm,
    word_topics,
)
from app.features.words.progress import record_level_change
from app.features.words.pronunciation import PRONUNCIATION_FIELDS, pronunciation_after_rename
from app.features.words.repository_queries import (
    active_words_stmt,
    apply_cefr_filter,
    apply_completeness_filter,
    apply_level_filter,
    apply_pos_filter,
    apply_word_search,
    count_stmt,
    ordered_word_stmt,
    paginate_stmt,
    with_word_details,
    words_for_topics_stmt,
)
from app.features.words.schemas import WordCreate, WordUpdate


def get_all_words(
    db: Session,
    topic_id: int | None = None,
    search: str | None = None,
    pos: str | None = None,
    cefr: str | None = None,
    level: int | None = None,
    completeness: str | None = None,
    page: int | None = None,
    page_size: int | None = None,
    sort: str = "term-asc",
    then_sort: str | None = None,
    levels: list[int] | None = None,
    positions: list[str] | None = None,
    cefr_levels: list[str] | None = None,
    topic_ids: list[int] | None = None,
    favorites_only: bool = False,
) -> list[Word] | tuple[list[Word], int]:
    stmt = _filtered_word_stmt(db, topic_id=topic_id, search=search, pos=pos, cefr=cefr,
        level=level, completeness=completeness, levels=levels, positions=positions,
        cefr_levels=cefr_levels, topic_ids=topic_ids, favorites_only=favorites_only)
    if page is not None and page_size is not None:
        total = db.scalar(count_stmt(stmt)) or 0
        stmt = paginate_stmt(ordered_word_stmt(stmt, sort, then_sort), page, page_size)
        return list(db.scalars(stmt).all()), total

    return list(db.scalars(ordered_word_stmt(stmt, sort, then_sort)).all())


def get_ordered_word_ids(db: Session, *, sort: str = "term-asc", then_sort: str | None = None, **filters) -> list[int]:
    """Load a navigation snapshot without loading vocabulary content for every word."""
    stmt = ordered_word_stmt(_filtered_word_stmt(db, **filters), sort, then_sort)
    return list(db.scalars(stmt.with_only_columns(Word.id)).all())


def _filtered_word_stmt(
    db: Session,
    topic_id: int | None = None,
    search: str | None = None,
    pos: str | None = None,
    cefr: str | None = None,
    level: int | None = None,
    completeness: str | None = None,
    levels: list[int] | None = None,
    positions: list[str] | None = None,
    cefr_levels: list[str] | None = None,
    topic_ids: list[int] | None = None,
    favorites_only: bool = False,
):
    stmt = active_words_stmt().where(Word.language == learning_language(db))
    if favorites_only:
        stmt = stmt.where(Word.is_favorite.is_(True))
    if topic_id is not None or topic_ids:
        from app.features.topics.api import get_active_subtree_topic_ids
        if topic_id is not None:
            stmt = words_for_topics_stmt(get_active_subtree_topic_ids(db, topic_id)).where(Word.language == learning_language(db))
        if topic_ids:
            selected_ids = {child_id for selected_id in topic_ids for child_id in get_active_subtree_topic_ids(db, selected_id)}
            selected = words_for_topics_stmt(list(selected_ids))
            stmt = stmt.where(Word.id.in_(selected.with_only_columns(Word.id)))
    if search:
        stmt = apply_word_search(stmt, search, translation_language(db), include_pinyin=learning_language(db) == "zh")
    if pos or positions:
        stmt = apply_pos_filter(stmt, [*(positions or []), *([pos] if pos else [])])
    if cefr or cefr_levels:
        stmt = apply_cefr_filter(stmt, [*(cefr_levels or []), *([cefr] if cefr else [])])
    if level is not None or levels:
        stmt = apply_level_filter(stmt, [*(levels or []), *([level] if level is not None else [])])
    if completeness:
        stmt = apply_completeness_filter(stmt, completeness, translation_language(db))

    return stmt


def get_word_by_id(db: Session, word_id: int) -> Word | None:
    return db.scalar(with_word_details(select(Word).where(Word.id == word_id, Word.language == learning_language(db)).where(Word.deleted_at.is_(None))))


def get_word_by_id_including_deleted(db: Session, word_id: int) -> Word | None:
    return db.scalar(with_word_details(select(Word).where(Word.id == word_id, Word.language == learning_language(db))).execution_options(populate_existing=True))


def get_deleted_words(db: Session) -> list[Word]:
    stmt = with_word_details(select(Word).where(Word.deleted_at.is_not(None), Word.language == learning_language(db)).order_by(Word.deleted_at.desc()))
    return list(db.scalars(stmt).all())


def hard_delete_deleted_words(db: Session, *, deleted_before: datetime | None = None) -> int:
    stmt = Word.__table__.delete().where(Word.deleted_at.isnot(None))
    if deleted_before is not None:
        stmt = stmt.where(Word.deleted_at < deleted_before)
    stmt = stmt.where(Word.language == learning_language(db))
    result = db.execute(stmt)
    return result.rowcount or 0


def hard_delete_words_by_ids(db: Session, word_ids: list[int]) -> int:
    if not word_ids:
        return 0
    result = db.execute(
        Word.__table__.delete().where(Word.id.in_(bindparam("orphan_word_ids", expanding=True))),
        {"orphan_word_ids": sorted(word_ids)},
    )
    return result.rowcount or 0


def count_active_words(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(Word).where(Word.deleted_at.is_(None), Word.language == learning_language(db))) or 0)


def get_word_knowledge_summary(db: Session, *, favorites_only: bool = False, **filters) -> dict[int, int]:
    stmt = _filtered_word_stmt(db, favorites_only=favorites_only, **filters)
    rows = db.execute(
        stmt.with_only_columns(Word.knowledge_level, func.count())
        .group_by(Word.knowledge_level)
    ).all()
    return {int(level or 0): int(count) for level, count in rows}


def get_word_knowledge_scope_total(db: Session, *, favorites_only: bool = False, **filters) -> int:
    return int(db.scalar(count_stmt(_filtered_word_stmt(db, favorites_only=favorites_only, **filters))) or 0)


def list_active_word_topic_levels(db: Session) -> list[tuple[int, int | None, int]]:
    rows = db.execute(
        select(Word.id, Word.knowledge_level, word_topics.c.topic_id)
        .join(word_topics, word_topics.c.word_id == Word.id)
        .join(Topic, Topic.id == word_topics.c.topic_id)
        .where(Word.deleted_at.is_(None))
        .where(Topic.deleted_at.is_(None))
        .where(Word.language == learning_language(db), Topic.language == learning_language(db))
        .order_by(Word.id.asc(), word_topics.c.topic_id.asc())
    ).all()
    return [
        (int(word_id), int(level) if level is not None else None, int(topic_id))
        for word_id, level, topic_id in rows
    ]


def create_word(db: Session, payload: WordCreate, *, commit: bool = True) -> Word:
    if "language" not in payload.model_fields_set:
        payload = payload.model_copy(update={"language": learning_language(db)})
    if payload.language != learning_language(db):
        raise HTTPException(400, "Word language must match the current library")
    lock_word_identities(db)
    pos_id = _resolve_pos_id(db, payload.part_of_speech)
    assert_no_duplicate_word(payload.term, existing_normalized_terms(db, payload.topic_ids, identity=(payload.language, pos_id) if pos_id is not None else None))
    topics = _load_topics(db, payload.topic_ids)

    word = Word(
        term=payload.term,
        language=payload.language,
        transliteration=payload.transliteration,
        definition=payload.definition if payload.translation_language == "ru" else None,
        explanation_groups={"en": {"definition": payload.definition, "notes": payload.notes}} if payload.translation_language == "en" else None,
        pronunciation_ipa=payload.pronunciation_ipa,
        pronunciation_audio_url=payload.pronunciation_audio_url,
        image_url=payload.image_url,
        part_of_speech_id=pos_id,
        cefr_level=payload.cefr_level,
        register=payload.register,
        countability=payload.countability,
        frequency_rank=payload.frequency_rank,
        knowledge_level=payload.knowledge_level,
        pattern=payload.pattern,
        notes=payload.notes if payload.translation_language == "ru" else None,
        is_active=payload.is_active,
        source=payload.source,
        topics=list(topics),
    )
    _sync_entry_tables(word, payload)
    db.add(word)
    _finalize_write(db, word, commit=commit)
    return word


def update_word(
    db: Session, word: Word, payload: WordUpdate, *, commit: bool = True, occurred_at: datetime | None = None
) -> Word:
    lock_word_identities(db)
    if isinstance(db, Session):
        # The router can load the object before another writer commits. The
        # lock serializes writes, but does not refresh SQLAlchemy's identity map.
        db.refresh(word)
    if payload.language is not None and payload.language != word.language:
        raise HTTPException(400, "Words cannot be moved between languages")
    effective_term = _effective_term(word, payload)
    target_topic_ids = _target_topic_ids(word, payload)
    if _requires_duplicate_check(word, payload, effective_term):
        assert_no_duplicate_word(
            effective_term,
            existing_normalized_terms(db, target_topic_ids, exclude_word_id=word.id,
                identity=(payload.language if payload.language is not None else word.language,
                    _resolve_pos_id(db, payload.part_of_speech) if "part_of_speech" in payload.model_fields_set else word.part_of_speech_id)),
        )

    old_level = word.knowledge_level
    stale = {}
    if payload.term is not None and payload.term != word.term:
        before = {"term": word.term, **{name: getattr(word, name, None) for name in PRONUNCIATION_FIELDS}}
        stale = pronunciation_after_rename(before, payload.model_dump(exclude_unset=True))
    for name in stale:
        setattr(word, name, None)
    if payload.translation_language == "en":
        fields = {key: getattr(payload, key) for key in ("definition", "notes") if key in payload.model_fields_set}
        if fields:
            groups = word.explanation_groups or {}
            word.explanation_groups = {**groups, "en": {**groups.get("en", {}), **fields}}
    for field, value in {**_word_attribute_updates(db, payload), **stale}.items():
        setattr(word, field, value)

    # Child-table edits also invalidate exported content, even without a scalar change.
    if payload.model_fields_set - {"progress_source", "translation_language"}:
        word.updated_at = datetime.now(UTC)
    _sync_entry_tables_for_update(db, word, payload)

    if payload.topic_ids is not None:
        word.topics = _load_topics(db, payload.topic_ids)

    if "knowledge_level" in payload.model_fields_set:
        source = payload.progress_source or PROGRESS_SOURCE_MANUAL
        is_review = source in (PROGRESS_SOURCE_SMART_REVIEW, PROGRESS_SOURCE_STUDY_LIST)
        if payload.knowledge_level is not None and (payload.knowledge_level != old_level or is_review):
            record_level_change(db, int(word.id), old_level, int(payload.knowledge_level), source, occurred_at=occurred_at)

    db.add(word)
    _finalize_write(db, word, commit=commit)
    return word


def soft_delete_word(db: Session, word: Word, *, commit: bool = True) -> Word:
    lock_word_identities(db)
    word.deleted_at = datetime.now(UTC)
    word.deleted_via_topic_id = None
    db.add(word)
    _finalize_write(db, word, commit=commit)
    return word


def restore_word(db: Session, word: Word, *, commit: bool = True) -> Word:
    lock_word_identities(db)
    word.deleted_at = None
    word.deleted_via_topic_id = None
    db.add(word)
    _finalize_write(db, word, commit=commit)
    return word


def bulk_update_words(
    db: Session,
    word_ids: list[int],
    knowledge_level: int | None = None,
    add_topic_ids: list[int] | None = None,
    remove_topic_ids: list[int] | None = None,
) -> int:
    lock_word_identities(db)
    if add_topic_ids or remove_topic_ids:
        assert_topics_exist(db, [*(add_topic_ids or []), *(remove_topic_ids or [])])
    words = list(db.scalars(
        select(Word).where(Word.id.in_(word_ids), Word.language == learning_language(db))
        .where(Word.deleted_at.is_(None)).execution_options(populate_existing=True)
    ).all())
    if not words:
        return 0

    add_topics = list(db.scalars(select(Topic).where(Topic.id.in_(add_topic_ids))).all()) if add_topic_ids else []
    remove_set = set(remove_topic_ids) if remove_topic_ids else set()

    # Validate the whole batch before applying any rating or topic changes.
    if add_topic_ids or remove_topic_ids:
        for word in words:
            target_ids = {t.id for t in word.topics if t.deleted_at is None} | {t.id for t in add_topics}
            if not target_ids - remove_set:
                raise WordRequiresTopicError(word.id)

    for word in words:
        if knowledge_level is not None:
            if word.knowledge_level != knowledge_level:
                record_level_change(db, word.id, word.knowledge_level, knowledge_level, PROGRESS_SOURCE_MANUAL)
            word.knowledge_level = knowledge_level
        if add_topics:
            existing_ids = {t.id for t in word.topics}
            for t in add_topics:
                if t.id not in existing_ids:
                    word.topics.append(t)
        if remove_set:
            word.topics = [t for t in word.topics if t.id not in remove_set]
        db.add(word)

    db.commit()
    return len(words)


def hard_delete_word(db: Session, word: Word) -> None:
    db.delete(word)
    db.commit()


# ── POS resolution ──

def _resolve_pos_id(db: Session, pos_name: str | None) -> int | None:
    if not pos_name:
        return None
    row = db.scalar(select(PartsOfSpeech).where(PartsOfSpeech.name == pos_name.strip().lower()))
    return row.id if row else None


# ── Entry table sync ──

def _sync_entry_tables(word: Word, payload) -> None:
    if payload.translation_entries:
        word.translation_items = [
            WordTranslation(position=i, value=v, language=payload.translation_language) for i, v in enumerate(_clean(payload.translation_entries))
        ]
    if payload.example_entries:
        word.example_items = [
            WordExample(position=i, value=v) for i, v in enumerate(_clean(payload.example_entries))
        ]
    if payload.synonym_entries:
        word.synonym_items = [
            WordSynonym(position=i, value=v) for i, v in enumerate(_clean(payload.synonym_entries))
        ]
    if payload.antonym_entries:
        word.antonym_items = [
            WordAntonym(position=i, value=v) for i, v in enumerate(_clean(payload.antonym_entries))
        ]
    if payload.collocation_entries:
        word.collocation_items = [
            WordCollocation(position=i, value=v) for i, v in enumerate(_clean(payload.collocation_entries))
        ]
    if payload.confusable_entries:
        word.confusable_items = [
            WordConfusable(position=i, value=e.value, explanation=e.explanation)
            for i, e in enumerate(payload.confusable_entries)
        ]
    if hasattr(payload, "verb_form") and payload.verb_form:
        vf = payload.verb_form
        word.verb_form = WordVerbForm(
            past_simple=vf.past_simple,
            past_participle=vf.past_participle,
            present_participle=vf.present_participle,
            third_person=vf.third_person,
        )


def _sync_entry_tables_for_update(db: Session, word: Word, payload: WordUpdate) -> None:
    fields = payload.model_fields_set
    if "translation_entries" in fields:
        word.translation_items = [item for item in word.translation_items if item.language != payload.translation_language]
        db.flush()
        if payload.translation_entries:
            word.translation_items.extend(
                WordTranslation(position=i, value=v, language=payload.translation_language) for i, v in enumerate(_clean(payload.translation_entries))
            )
    if "example_entries" in fields:
        word.example_items = []
        db.flush()
        if payload.example_entries:
            word.example_items = [
                WordExample(position=i, value=v) for i, v in enumerate(_clean(payload.example_entries))
            ]
    if "synonym_entries" in fields:
        word.synonym_items = []
        db.flush()
        if payload.synonym_entries:
            word.synonym_items = [
                WordSynonym(position=i, value=v) for i, v in enumerate(_clean(payload.synonym_entries))
            ]
    if "antonym_entries" in fields:
        word.antonym_items = []
        db.flush()
        if payload.antonym_entries:
            word.antonym_items = [
                WordAntonym(position=i, value=v) for i, v in enumerate(_clean(payload.antonym_entries))
            ]
    if "collocation_entries" in fields:
        word.collocation_items = []
        db.flush()
        if payload.collocation_entries:
            word.collocation_items = [
                WordCollocation(position=i, value=v) for i, v in enumerate(_clean(payload.collocation_entries))
            ]
    if "confusable_entries" in fields:
        word.confusable_items = []
        db.flush()
        if payload.confusable_entries:
            word.confusable_items = [
                WordConfusable(position=i, value=e.value, explanation=e.explanation)
                for i, e in enumerate(payload.confusable_entries)
            ]
    if "verb_form" in fields:
        if payload.verb_form:
            vf = payload.verb_form
            if word.verb_form:
                word.verb_form.past_simple = vf.past_simple
                word.verb_form.past_participle = vf.past_participle
                word.verb_form.present_participle = vf.present_participle
                word.verb_form.third_person = vf.third_person
            else:
                word.verb_form = WordVerbForm(
                    past_simple=vf.past_simple,
                    past_participle=vf.past_participle,
                    present_participle=vf.present_participle,
                    third_person=vf.third_person,
                )
        else:
            word.verb_form = None


def _clean(entries: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in entries:
        v = raw.strip()
        if not v:
            continue
        key = v.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append(v)
    return result


# ── Helpers ──

def _load_topics(db: Session, topic_ids: list[int]) -> list[Topic]:
    return list(db.scalars(select(Topic).where(Topic.id.in_(topic_ids), Topic.language == learning_language(db))).all())


def _finalize_write(db: Session, word: Word, *, commit: bool) -> None:
    if commit:
        db.commit()
        db.refresh(word)
    else:
        db.flush()


def _effective_term(word: Word, payload: WordUpdate) -> str:
    data = payload.model_dump(exclude_unset=True, exclude={"topic_ids", "progress_source"})
    return data.get("term", word.term)


def _target_topic_ids(word: Word, payload: WordUpdate) -> list[int]:
    return payload.topic_ids if payload.topic_ids is not None else [int(topic.id) for topic in word.topics]


def _requires_duplicate_check(word: Word, payload: WordUpdate, effective_term: str) -> bool:
    data = payload.model_dump(exclude_unset=True, exclude={"topic_ids", "progress_source"})
    term_changed = "term" in data and effective_term != word.term
    topics_changed = payload.topic_ids is not None and set(payload.topic_ids) != {int(topic.id) for topic in word.topics}
    pos_changed = "part_of_speech" in data and payload.part_of_speech != (word.part_of_speech.name if word.part_of_speech else None)
    language_changed = payload.language is not None and payload.language != word.language
    return term_changed or topics_changed or pos_changed or language_changed


def _word_attribute_updates(db: Session, payload: WordUpdate) -> dict[str, object]:
    exclude = {
        "translation_language",
        "topic_ids", "progress_source",
        "translation_entries", "example_entries",
        "synonym_entries", "antonym_entries",
        "collocation_entries", "confusable_entries",
        "verb_form", "part_of_speech",
    }
    if payload.translation_language == "en":
        exclude.update({"definition", "notes"})
    result = payload.model_dump(exclude_unset=True, exclude=exclude)
    if "part_of_speech" in payload.model_fields_set:
        result["part_of_speech_id"] = _resolve_pos_id(db, payload.part_of_speech)
    return result
