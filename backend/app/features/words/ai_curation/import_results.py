from __future__ import annotations

from dataclasses import dataclass

from app.features.words.ai_curation.schemas import AiCurationImportResponse, CreatedTopicResult


@dataclass(frozen=True)
class AiCurationImportExecution:
    created_topic_results: list[CreatedTopicResult]
    created_word_ids: list[int]
    updated_word_ids: list[int]
    reassigned_word_ids: list[int]
    unchanged: int


def build_import_response(
    source_topic,
    payload,
    execution: AiCurationImportExecution,
) -> AiCurationImportResponse:
    created_topics = execution.created_topic_results
    if payload.dry_run:
        created_topics = [topic.model_copy(update={"id": None}) for topic in created_topics]
    return AiCurationImportResponse(
        source_topic_id=source_topic.id,
        source_topic_name=source_topic.name,
        dry_run=payload.dry_run,
        created_topics=created_topics,
        created_words=len(execution.created_word_ids),
        updated_words=len(execution.updated_word_ids),
        reassigned_words=len(execution.reassigned_word_ids),
        unchanged=execution.unchanged,
        created_word_ids=[] if payload.dry_run else execution.created_word_ids,
        updated_word_ids=execution.updated_word_ids,
        reassigned_word_ids=execution.reassigned_word_ids,
    )
