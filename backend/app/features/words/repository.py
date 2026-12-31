from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import bindparam, func, select
from sqlalchemy.orm import Session, selectinload

from app.features.languages.catalog import learning_language, translation_language
from app.features.topics.exceptions import MissingTopicsError
from app.features.topics.model import Topic
from app.features.words.constants import (
    PROGRESS_SOURCE_MANUAL,
    PROGRESS_SOURCE_SMART_REVIEW,
    PROGRESS_SOURCE_STUDY_LIST,
)
from app.features.words.domain import (
    assert_no_duplicate_word,
    assert_word_restore_allowed,
    existing_normalized_terms,
    lock_word_identities,
)
from app.features.words.enrichment import visible_topic_ids
from app.features.words.exceptions import WordRequiresTopicError
from app.features.words.model import (
    PartsOfSpeech,
    Word,
    word_topics,
)
from app.features.words.multivalue import sync_word_entries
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
    has_any_topic,
    ordered_word_stmt,
    with_word_details,
)
from app.features.words.schemas import WordCreate, WordUpdate

__all__ = [
    "assert_no_duplicate_word",
    "assert_word_restore_allowed",
    "bulk_update_words",
    "count_active_words",
    "create_word",
    "existing_normalized_terms",
    "get_all_words",
    "get_deleted_words",
    "get_ordered_word_ids",
    "get_word_by_id",
    "get_word_by_id_including_deleted",
    "get_word_knowledge_summary",
    "get_word_page_by_ids",
    "hard_delete_deleted_words",
    "hard_delete_word",
    "hard_delete_words_by_ids",
    "list_topic_progress",
    "restore_word",
    "soft_delete_word",
    "update_word",
]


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
        offset = (page - 1) * page_size
        if offset >= total:
            return [], total
        stmt = ordered_word_stmt(stmt, sort, then_sort).offset(offset).limit(page_size)
        return list(db.scalars(stmt).all()), total

    return list(db.scalars(ordered_word_stmt(stmt, sort, then_sort)).all())


def get_ordered_word_ids(db: Session, *, sort: str = "term-asc", then_sort: str | None = None, **filters) -> list[int]:
    """Load a navigation snapshot without loading vocabulary content for every word."""
    stmt = ordered_word_stmt(_filtered_word_stmt(db, **filters), sort, then_sort)
    return list(db.scalars(stmt.with_only_columns(Word.id)).all())


def get_word_page_by_ids(db: Session, ids: list[int]) -> list[Word]:
    """Hydrate just the displayed slice in the order of the navigation snapshot."""
    if not ids:
        return []
    stmt = active_words_stmt().where(Word.language == learning_language(db), Word.id.in_(ids))
    by_id = {word.id: word for word in db.scalars(with_word_details(stmt, join_scalars=True))}
    # Another device can move a word to Trash after the sequence was read.
    return [by_id[word_id] for word_id in ids if word_id in by_id]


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
    if topic_id is not None or topic_ids:
        from app.features.topics.api import get_active_subtree_topic_ids

        if topic_id is not None:
            stmt = stmt.where(has_any_topic(get_active_subtree_topic_ids(db, topic_id)))
        if topic_ids:
            stmt = stmt.where(has_any_topic(get_active_subtree_topic_ids(db, topic_ids)))
    if favorites_only:
        stmt = stmt.where(Word.is_favorite.is_(True))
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


def get_word_by_id(db: Session, word_id: int, *, for_write: bool = False) -> Word | None:
    stmt = active_words_stmt().where(Word.id == word_id, Word.language == learning_language(db))
    # Writers reload under the identity lock. Preloading child collections here
    # would fetch them again when serializing the post-lock response.
    return db.scalar(stmt if for_write else with_word_details(stmt, join_scalars=True))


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
        Word.__table__.delete().where(
            Word.language == learning_language(db),
            Word.id.in_(bindparam("orphan_word_ids", expanding=True)),
        ),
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


def list_topic_progress(db: Session) -> list[tuple[int, int, int, int]]:
    """Return one aggregate per topic, including topics with no active words."""
    language = learning_language(db)
    visible = (Topic.deleted_at.is_(None), Topic.language == language)
    tree = select(Topic.id.label("topic"), Topic.id.label("ancestor")).where(*visible).cte(
        "topic_ancestors", recursive=True
    )
    # UNION terminates legacy cycles. A word linked to siblings counts once at their parent.
    tree = tree.union(
        select(Topic.id, tree.c.ancestor).join(tree, Topic.parent_topic_id == tree.c.topic).where(*visible)
    )
    members = (
        select(tree.c.ancestor, Word.id, Word.knowledge_level)
        .select_from(tree)
        .join(word_topics, tree.c.topic == word_topics.c.topic_id)
        .join(Word, Word.id == word_topics.c.word_id)
        .where(Word.deleted_at.is_(None), Word.language == language)
        .distinct()
        .subquery()
    )
    level = members.c.knowledge_level
    rated = level.in_((1, 3, 4))
    stmt = (
        select(
            Topic.id,
            func.count(members.c.id),
            func.coalesce(func.sum(level - 1).filter(rated), 0),
            func.count().filter(rated),
        )
        .outerjoin(members, members.c.ancestor == Topic.id)
        .where(*visible)
        .group_by(Topic.id)
    )
    return [tuple(row) for row in db.execute(stmt)]


def create_word(db: Session, payload: WordCreate, *, commit: bool = True) -> Word:
    if "language" not in payload.model_fields_set:
        payload = payload.model_copy(update={"language": learning_language(db)})
    if payload.language != learning_language(db):
        raise HTTPException(400, "Word language must match the current library")
    lock_word_identities(db)
    pos_id = _resolve_pos_id(db, payload.part_of_speech)
    identity = (payload.language, pos_id) if pos_id is not None else None
    assert_no_duplicate_word(
        payload.term, existing_normalized_terms(db, payload.topic_ids, identity=identity)
    )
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
    sync_word_entries(db, word, payload)
    db.add(word)
    _finalize_write(db, word, commit=commit)
    return word


def update_word(
    db: Session, word: Word, payload: WordUpdate, *, commit: bool = True, occurred_at: datetime | None = None
) -> Word:
    word = _active_word_for_write(db, word)
    if payload.language is not None and payload.language != word.language:
        raise HTTPException(400, "Words cannot be moved between languages")
    topics = _load_topics(db, payload.topic_ids, word) if payload.topic_ids is not None else None
    attributes = _word_attribute_updates(db, payload)
    term = payload.term if payload.term is not None else word.term
    pos_id = attributes.get("part_of_speech_id", word.part_of_speech_id)
    # Identity is global within the language. Changing only topic links cannot create a duplicate.
    if term != word.term or pos_id != word.part_of_speech_id:
        assert_no_duplicate_word(
            term,
            existing_normalized_terms(db, exclude_word_id=word.id, identity=(word.language, pos_id)),
        )

    old_level = word.knowledge_level
    if payload.term is not None and payload.term != word.term:
        before = {"term": word.term, **{name: getattr(word, name, None) for name in PRONUNCIATION_FIELDS}}
        attributes.update(pronunciation_after_rename(before, attributes))
    if payload.translation_language == "en":
        fields = {key: getattr(payload, key) for key in ("definition", "notes") if key in payload.model_fields_set}
        if fields:
            groups = word.explanation_groups or {}
            word.explanation_groups = {**groups, "en": {**groups.get("en", {}), **fields}}
    for field, value in attributes.items():
        setattr(word, field, value)

    # Child-table edits also invalidate exported content, even without a scalar change.
    if payload.model_fields_set - {"progress_source", "translation_language"}:
        word.updated_at = datetime.now(UTC)
    sync_word_entries(db, word, payload)

    if topics is not None:
        word.topics = topics

    if "knowledge_level" in payload.model_fields_set:
        source = payload.progress_source or PROGRESS_SOURCE_MANUAL
        is_review = source in (PROGRESS_SOURCE_SMART_REVIEW, PROGRESS_SOURCE_STUDY_LIST)
        if payload.knowledge_level is not None and (payload.knowledge_level != old_level or is_review):
            record_level_change(db, int(word.id), old_level, int(payload.knowledge_level), source, occurred_at=occurred_at)

    db.add(word)
    _finalize_write(db, word, commit=commit)
    return word


def soft_delete_word(db: Session, word: Word, *, commit: bool = True) -> Word:
    word = _active_word_for_write(db, word)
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
    add_ids = set(add_topic_ids or ())
    remove_ids = set(remove_topic_ids or ())
    stmt = select(Word).where(
        Word.id.in_(word_ids), Word.language == learning_language(db), Word.deleted_at.is_(None)
    )
    additions = []
    if add_ids or remove_ids:
        topics = _load_topics(db, sorted(add_ids | remove_ids))
        add_ids -= remove_ids
        additions = [topic for topic in topics if topic.id in add_ids]
        stmt = stmt.options(selectinload(Word.topics))
    words = db.scalars(stmt.execution_options(populate_existing=True)).all()
    if not words:
        return 0

    # Check the whole batch before changing ratings or links.
    if remove_ids and not add_ids:
        for word in words:
            if not set(visible_topic_ids(word)) - remove_ids:
                raise WordRequiresTopicError(word.id)

    for word in words:
        if knowledge_level is not None:
            if word.knowledge_level != knowledge_level:
                record_level_change(db, word.id, word.knowledge_level, knowledge_level, PROGRESS_SOURCE_MANUAL)
            word.knowledge_level = knowledge_level
        if additions or remove_ids:
            existing = {topic.id for topic in word.topics}
            if add_ids - existing or remove_ids & existing:
                word.topics = [topic for topic in word.topics if topic.id not in remove_ids]
                word.topics.extend(topic for topic in additions if topic.id not in existing)
                # Association-table writes alone do not trigger Word.updated_at.
                word.updated_at = datetime.now(UTC)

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
    if row is None:
        raise HTTPException(422, "Unknown part of speech")
    return row.id


# ── Helpers ──

def _active_word_for_write(db: Session, word: Word) -> Word:
    lock_word_identities(db)
    if isinstance(db, Session):
        # A different device may have deleted the word between the router read and the lock.
        word = db.get(Word, word.id, populate_existing=True)
        if word is None or word.deleted_at is not None or word.language != learning_language(db):
            raise HTTPException(404, "Word not found")
    return word


def _load_topics(db: Session, topic_ids: list[int], word: Word | None = None) -> list[Topic]:
    # Validate under the word lock, even when a router already checked the request.
    active = list(db.scalars(
        select(Topic)
        .where(Topic.id.in_(topic_ids), Topic.language == learning_language(db))
        .where(Topic.deleted_at.is_(None))
        .execution_options(populate_existing=True)
    ).all())
    missing = set(topic_ids) - {topic.id for topic in active}
    if missing and word is not None and active:
        # An offline edit can retain a pre-existing link to Trash alongside active topics.
        retained = [topic for topic in word.topics if topic.id in missing
                    and topic.deleted_at is not None and topic.language == word.language]
        missing.difference_update(topic.id for topic in retained)
        active.extend(retained)
    if missing:
        raise MissingTopicsError(sorted(missing))
    return active


def _finalize_write(db: Session, word: Word, *, commit: bool) -> None:
    if commit:
        db.commit()
        db.refresh(word)
    else:
        db.flush()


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
