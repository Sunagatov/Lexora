from __future__ import annotations

from sqlalchemy.orm import Session

from app.features.languages.catalog import translation_language
from app.features.topics.api import get_active_subtree_topic_ids, get_active_topic_or_none
from app.features.words.ai_review.exceptions import AiReviewImportError
from app.features.words.ai_review.export_support import (
    EXPORT_INSTRUCTIONS,
)
from app.features.words.ai_review.export_support import (
    build_topic_ai_review_export as _build_topic_ai_review_export,
)
from app.features.words.ai_review.import_support import (
    assert_import_words_present,
    assert_not_stale,
    assert_term_matches,
)
from app.features.words.ai_review.import_support import (
    assert_unique_word_ids as _assert_unique_word_ids,
)
from app.features.words.ai_review.schemas import (
    AiReviewExportResponse,
    AiReviewImportRequest,
    AiReviewImportResponse,
)
from app.features.words.ai_word_fields import build_word_patch
from app.features.words.ai_word_queries import load_import_words
from app.features.words.api import lock_word_identities, update_word
from app.features.words.exceptions import DuplicateWordInTopicError

__all__ = [
    "EXPORT_INSTRUCTIONS",
    "AiReviewImportError",
    "build_topic_ai_review_export",
    "import_topic_ai_review",
]


def _get_topic(db: Session, topic_id: int):
    topic = get_active_topic_or_none(db, topic_id)
    if topic is None:
        raise AiReviewImportError(f"Topic {topic_id} not found")
    return topic


def build_topic_ai_review_export(
    db: Session,
    topic_id: int,
    page: int,
    page_size: int,
) -> AiReviewExportResponse:
    if translation_language(db) != "ru":
        raise AiReviewImportError(
            "This legacy review format uses Russian translations; use the workbook preview for English content"
        )
    topic = _get_topic(db, topic_id)
    subtree_topic_ids = get_active_subtree_topic_ids(db, topic.id)
    return _build_topic_ai_review_export(
        db,
        topic,
        subtree_topic_ids,
        page=page,
        page_size=page_size,
    )


def import_topic_ai_review(db: Session, payload: AiReviewImportRequest) -> AiReviewImportResponse:
    if translation_language(db) != "ru":
        raise AiReviewImportError(
            "This legacy review format uses Russian translations; use the workbook preview for English content"
        )
    word_ids = [word.id for word in payload.words]
    _assert_unique_word_ids(word_ids, AiReviewImportError)
    try:
        lock_word_identities(db)
        topic = _get_topic(db, payload.topic_id)
        subtree = get_active_subtree_topic_ids(db, topic.id)
        words_by_id = load_import_words(db, subtree, word_ids)
        assert_import_words_present(payload, words_by_id, topic.name, AiReviewImportError)
        assert_term_matches(payload, words_by_id, AiReviewImportError)
        assert_not_stale(payload, words_by_id, AiReviewImportError)

        updated_ids = []
        for item in payload.words:
            word = words_by_id[item.id]
            patch = build_word_patch(word, item)
            if patch is not None:
                update_word(db, word, patch, commit=False)
                updated_ids.append(word.id)

        response = AiReviewImportResponse(
            topic_id=topic.id,
            topic_name=topic.name,
            dry_run=payload.dry_run,
            updated=len(updated_ids),
            unchanged=len(payload.words) - len(updated_ids),
            updated_word_ids=updated_ids,
        )
        if payload.dry_run:
            db.rollback()
        else:
            db.commit()
        return response
    except Exception as error:
        db.rollback()
        if isinstance(error, DuplicateWordInTopicError):
            raise AiReviewImportError(str(error)) from error
        raise
