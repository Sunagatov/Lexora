from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from app.features.words.ai_curation.common import AiCurationImportError
from app.features.words.ai_curation.schemas import AiCurationImportRequest, TopicRef
from app.features.words.import_timestamps import as_utc
from app.features.words.model import Word


@dataclass(frozen=True)
class AiCurationImportOperations:
    create_topic: Callable[..., object]
    create_word: Callable[..., object]
    update_word: Callable[..., object]
    resolve_topic_ref: Callable[..., object]


def _assert_unique_ids(ids: list[int], label: str) -> None:
    duplicates = sorted(word_id for word_id, count in Counter(ids).items() if count > 1)
    if duplicates:
        raise AiCurationImportError(f"Duplicate {label} word ids in payload: {duplicates}")


def _collect_existing_word_ids(payload: AiCurationImportRequest) -> list[int]:
    update_ids = [op.id for op in payload.word_updates]
    reassign_ids = [op.id for op in payload.word_reassigns]
    _assert_unique_ids(update_ids, "existing")
    _assert_unique_ids(reassign_ids, "reassign")
    return sorted(set(update_ids + reassign_ids))


def _validate_payload_ids(existing_ids: list[int], words_by_id: dict[int, Word]) -> None:
    missing_ids = sorted(set(existing_ids) - set(words_by_id))
    if missing_ids:
        raise AiCurationImportError(f"These word ids do not exist in source topic: {missing_ids}")


def _check_stale(word: Word, exported_at: datetime, label: str) -> None:
    if word.updated_at is not None and as_utc(word.updated_at) > as_utc(exported_at):
        raise AiCurationImportError(
            f"{label}: word {word.id} ('{word.term}') was modified after export "
            f"(word.updated_at={word.updated_at.isoformat()}, "
            f"exported_at={exported_at.isoformat()}). Re-export and re-run."
        )


def _resolve_topic_id_set(
    operations: AiCurationImportOperations,
    db,
    refs: list[TopicRef],
    created_topics,
) -> set[int]:
    return {operations.resolve_topic_ref(db, ref, created_topics).id for ref in refs}
