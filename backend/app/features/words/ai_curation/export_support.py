from __future__ import annotations

from datetime import UTC, datetime

from app.features.topics.api import count_active_topics, list_active_topics_page_rows
from app.features.words.ai_curation.export_mapping import (
    _source_topic_summary,
    _topic_summary_from_row,
    _word_to_export,
    _word_to_lean_export,
)
from app.features.words.ai_curation.schemas import (
    AiCurationAllowedValues,
    AiCurationTopicListResponse,
    AiCurationTopicWordsLeanResponse,
    AiCurationTopicWordsResponse,
    PaginationMeta,
)
from app.features.words.ai_word_queries import (
    load_topic_words,
)
from app.features.words.constants import (
    CEFR_LEVELS,
    COUNTABILITY_VALUES,
    LANGUAGES,
    PART_OF_SPEECH_VALUES,
    REGISTER_VALUES,
)
from app.features.words.model import Word, word_topics

EXPORT_INSTRUCTIONS = [
    "Return valid JSON only. No markdown fences. No explanation.",
    "schema_version must be 'lexora.ai-curation.v2'.",
    "Copy source_topic.id to source_topic_id, keep exported_at and set dry_run to true.",
    "Use word_updates with the id and only the fields to change. Include pronunciation_ipa for IPA.",
    "Use word_creates with term, translation_entries, target_topic_refs and any other applicable fields.",
    "Use word_reassigns to move words between topics.",
    "For example enrichment, skip words that already have 3 strong example sentences.",
    "Use only allowed countability and part_of_speech values from allowed_values.",
    "Check for duplicates across the whole learning language, including other topics.",
]


def list_topics_page(db, page: int, page_size: int) -> AiCurationTopicListResponse:
    total = count_active_topics(db)
    offset = (page - 1) * page_size
    pagination = PaginationMeta.build(page=page, page_size=page_size, total_items=total)
    if offset >= total:
        return AiCurationTopicListResponse(items=[], pagination=pagination)
    rows = list_active_topics_page_rows(
        db,
        offset=offset,
        page_size=page_size,
        word_cls=Word,
        word_topics_table=word_topics,
    )
    return AiCurationTopicListResponse(
        items=[_topic_summary_from_row(row) for row in rows],
        pagination=pagination,
    )


def export_topic_words_page(
    db,
    topic,
    subtree_topic_ids: list[int],
    page: int,
    page_size: int,
) -> AiCurationTopicWordsResponse:
    exported_at = datetime.now(UTC)
    total, words = load_topic_words(
        db,
        subtree_topic_ids,
        page=page,
        page_size=page_size,
        needs_examples_only=False,
    )
    return AiCurationTopicWordsResponse(
        exported_at=exported_at,
        source_topic=_source_topic_summary(topic, total),
        pagination=PaginationMeta.build(page=page, page_size=page_size, total_items=total),
        allowed_values=AiCurationAllowedValues(
            countability=list(COUNTABILITY_VALUES),
            part_of_speech=list(PART_OF_SPEECH_VALUES),
            cefr_level=list(CEFR_LEVELS),
            register=list(REGISTER_VALUES),
            language=list(LANGUAGES),
        ),
        instructions=EXPORT_INSTRUCTIONS,
        words=[_word_to_export(word) for word in words],
    )


def export_topic_words_lean_page(
    db,
    topic,
    subtree_topic_ids: list[int],
    page: int,
    page_size: int,
    *,
    needs_examples_only: bool,
) -> AiCurationTopicWordsLeanResponse:
    exported_at = datetime.now(UTC)
    total, words = load_topic_words(
        db,
        subtree_topic_ids,
        page=page,
        page_size=page_size,
        needs_examples_only=needs_examples_only,
    )
    return AiCurationTopicWordsLeanResponse(
        source_topic_id=topic.id,
        exported_at=exported_at,
        total_words=total,
        words=[_word_to_lean_export(word) for word in words],
    )
