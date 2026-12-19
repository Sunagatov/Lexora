from __future__ import annotations

from collections import Counter

from app.features.words.ai_review.schemas import AiReviewImportRequest
from app.features.words.import_timestamps import as_utc
from app.features.words.model import Word


def assert_unique_word_ids(word_ids: list[int], error_cls) -> None:
    duplicates = sorted(word_id for word_id, count in Counter(word_ids).items() if count > 1)
    if duplicates:
        raise error_cls(f"Duplicate word ids in payload: {duplicates}")


def assert_import_words_present(
    payload: AiReviewImportRequest,
    words_by_id: dict[int, Word],
    topic_name: str,
    error_cls,
) -> None:
    word_ids = [word.id for word in payload.words]
    missing_ids = sorted(set(word_ids) - set(words_by_id))
    if missing_ids:
        raise error_cls(f"These word ids do not exist in topic '{topic_name}': {missing_ids}")


def assert_term_matches(
    payload: AiReviewImportRequest, words_by_id: dict[int, Word], error_cls
) -> None:
    for item in payload.words:
        word = words_by_id[item.id]
        if item.term != word.term:
            raise error_cls(
                f"Word {item.id} term mismatch: expected '{word.term}', got '{item.term}'"
            )


def assert_not_stale(
    payload: AiReviewImportRequest, words_by_id: dict[int, Word], error_cls
) -> None:
    if payload.exported_at is None:
        return
    for item in payload.words:
        word = words_by_id[item.id]
        if word.updated_at is not None and as_utc(word.updated_at) > as_utc(payload.exported_at):
            raise error_cls(
                f"Word {word.id} ('{word.term}') was modified after export "
                f"(word.updated_at={word.updated_at.isoformat()}, "
                f"exported_at={payload.exported_at.isoformat()}). Re-export and re-run."
            )
