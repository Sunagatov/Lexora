from __future__ import annotations

from sqlalchemy.orm import Session

from app.features.languages.catalog import translation_language
from app.features.topics.api import create_topic_from_values as _create_topic_from_values
from app.features.topics.api import get_active_subtree_topic_ids
from app.features.topics.exceptions import (
    InvalidTopicNameError,
    InvalidTopicParentError,
    TopicNameConflictError,
    TopicSlugConflictError,
)
from app.features.words.ai_curation.common import AiCurationImportError, _get_topic
from app.features.words.ai_curation.import_loading import (
    resolve_topic_ref as _resolve_topic_ref,
)
from app.features.words.ai_curation.import_operations import (
    _process_topic_operations,
    _process_word_creates,
    _process_word_reassigns,
    _process_word_updates,
)
from app.features.words.ai_curation.import_results import (
    AiCurationImportExecution,
    build_import_response,
)
from app.features.words.ai_curation.import_support import (
    AiCurationImportOperations,
    _check_stale,
    _collect_existing_word_ids,
    _validate_payload_ids,
)
from app.features.words.ai_curation.schemas import (
    AiCurationImportRequest,
    AiCurationImportResponse,
    CreateTopicOperation,
)
from app.features.words.ai_word_queries import load_import_words
from app.features.words.api import create_word, lock_word_identities, update_word
from app.features.words.exceptions import DuplicateWordInTopicError


def create_topic(db: Session, payload: CreateTopicOperation, commit: bool = True):
    return _create_topic_from_values(
        db,
        name=payload.name,
        description=payload.description,
        parent_topic_id=payload.parent_topic_id,
        is_active=payload.is_active,
        commit=commit,
    )


def _default_operations() -> AiCurationImportOperations:
    return AiCurationImportOperations(
        create_topic=create_topic,
        create_word=create_word,
        update_word=update_word,
        resolve_topic_ref=_resolve_topic_ref,
    )


def import_ai_curation(
    db: Session,
    payload: AiCurationImportRequest,
    operations: AiCurationImportOperations | None = None,
) -> AiCurationImportResponse:
    if translation_language(db) != "ru":
        raise AiCurationImportError(
            "This legacy curation format uses Russian translations; use the workbook preview for English content"
        )
    operations = operations or _default_operations()
    try:
        existing_ids = _collect_existing_word_ids(payload)
        # Take the same lock as the editor before reading the state used for stale checks.
        lock_word_identities(db)
        source_topic = _get_topic(db, payload.source_topic_id)
        subtree = get_active_subtree_topic_ids(db, source_topic.id) if existing_ids else []
        words_by_id = load_import_words(db, subtree, existing_ids)
        _validate_payload_ids(existing_ids, words_by_id)

        # Compare every operation with the original state before our own writes.
        if payload.exported_at is not None:
            for operation in payload.word_updates:
                _check_stale(words_by_id[operation.id], payload.exported_at, "update_existing_word")
            for operation in payload.word_reassigns:
                _check_stale(words_by_id[operation.id], payload.exported_at, "reassign_word_topics")
        created_topics, created_topic_results = _process_topic_operations(db, payload, operations)
        updated_word_ids, updates_unchanged = _process_word_updates(
            db, payload, words_by_id, operations
        )
        created_word_ids = _process_word_creates(db, payload, created_topics, operations)
        reassigned_word_ids, reassigns_unchanged = _process_word_reassigns(
            db,
            payload,
            words_by_id,
            created_topics,
            operations,
        )

        unchanged = updates_unchanged + reassigns_unchanged
        response = build_import_response(
            source_topic,
            payload,
            AiCurationImportExecution(
                created_topic_results=created_topic_results,
                created_word_ids=created_word_ids,
                updated_word_ids=updated_word_ids,
                reassigned_word_ids=reassigned_word_ids,
                unchanged=unchanged,
            ),
        )
        if payload.dry_run:
            db.rollback()
        else:
            db.commit()
        return response
    except Exception as error:
        db.rollback()
        if isinstance(error, InvalidTopicNameError):
            raise AiCurationImportError(
                f"Cannot generate a valid slug from topic name '{error.name}'"
            ) from error
        if isinstance(
            error, (TopicSlugConflictError, TopicNameConflictError, InvalidTopicParentError)
        ):
            raise AiCurationImportError(error.detail) from error
        if isinstance(error, DuplicateWordInTopicError):
            raise AiCurationImportError(str(error)) from error
        raise
