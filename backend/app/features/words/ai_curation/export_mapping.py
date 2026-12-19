from __future__ import annotations

from app.features.words.ai_curation.schemas import (
    AiCurationTopicSummary,
    AiCurationWord,
    AiCurationWordLean,
)
from app.features.words.ai_word_fields import export_word_fields
from app.features.words.enrichment import (
    EXAMPLE_TARGET_COUNT,
    example_count,
    example_enrichment_status,
    needs_example_enrichment,
    visible_topic_ids,
)
from app.features.words.model import Word


def _topic_summary_from_row(row) -> AiCurationTopicSummary:
    return AiCurationTopicSummary(
        id=int(row.id),
        name=str(row.name),
        slug=str(row.slug),
        description=row.description,
        is_active=bool(row.is_active),
        word_count=int(row.word_count),
    )


def _source_topic_summary(topic, total: int) -> AiCurationTopicSummary:
    return AiCurationTopicSummary(
        id=topic.id,
        name=topic.name,
        slug=topic.slug,
        description=topic.description,
        is_active=topic.is_active,
        word_count=total,
    )


def _word_to_export(word: Word) -> AiCurationWord:
    ec = example_count(word)
    return AiCurationWord(
        **export_word_fields(word),
        topic_ids=visible_topic_ids(word),
        pronunciation_ipa=getattr(word, "pronunciation_ipa", None),
        example_count=ec,
        example_target_count=EXAMPLE_TARGET_COUNT,
        example_status=example_enrichment_status(ec),
        needs_example_enrichment=needs_example_enrichment(word),
        is_active=word.is_active,
    )


def _word_to_lean_export(word: Word) -> AiCurationWordLean:
    count = example_count(word)
    return AiCurationWordLean(
        id=word.id,
        term=word.term,
        example_entries=[item.value for item in getattr(word, "example_items", [])] or None,
        example_count=count,
        example_target_count=EXAMPLE_TARGET_COUNT,
        example_status=example_enrichment_status(count),
        needs_example_enrichment=needs_example_enrichment(word),
    )
