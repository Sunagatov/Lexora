from __future__ import annotations

import math
from datetime import UTC, datetime

from app.features.words.ai_review.schemas import (
    AiReviewAllowedValues,
    AiReviewExportResponse,
    AiReviewPagination,
    AiReviewTopic,
    AiReviewWord,
)
from app.features.words.ai_word_fields import export_word_fields
from app.features.words.ai_word_queries import load_topic_words
from app.features.words.constants import (
    CEFR_LEVELS,
    COUNTABILITY_VALUES,
    LANGUAGES,
    PART_OF_SPEECH_VALUES,
    REGISTER_VALUES,
)

EXPORT_INSTRUCTIONS = [
    "Return JSON with schema_version, exported_at, topic_id, dry_run and words. Set dry_run to true.",
    "For each word include id, term and only the editable fields that changed.",
    "Omit language, verb_form, confusable_entries and export metadata from each word.",
    "Only enrich existing words from this topic; do not add, remove, rename, or duplicate words.",
    "Keep every word id and term unchanged.",
    "Use example_entries for examples; keep each example as one string.",
    "Use only allowed countability, part_of_speech, cefr_level, and register values from allowed_values.",
]


def build_topic_ai_review_export(
    db,
    topic,
    subtree_topic_ids: list[int],
    page: int,
    page_size: int,
) -> AiReviewExportResponse:
    exported_at = datetime.now(UTC)
    total_words, words = load_topic_words(db, subtree_topic_ids, page=page, page_size=page_size)
    total_pages = max(1, math.ceil(total_words / page_size))
    return AiReviewExportResponse(
        exported_at=exported_at,
        topic_id=topic.id,
        topic=AiReviewTopic(id=topic.id, name=topic.name),
        pagination=AiReviewPagination(
            page=page,
            page_size=page_size,
            total_words=total_words,
            total_pages=total_pages,
        ),
        allowed_values=AiReviewAllowedValues(
            countability=list(COUNTABILITY_VALUES),
            part_of_speech=list(PART_OF_SPEECH_VALUES),
            cefr_level=list(CEFR_LEVELS),
            register=list(REGISTER_VALUES),
            language=list(LANGUAGES),
        ),
        instructions=EXPORT_INSTRUCTIONS,
        words=[AiReviewWord(**export_word_fields(word)) for word in words],
    )
