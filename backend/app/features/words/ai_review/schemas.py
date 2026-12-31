from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.features.words.ai_word_schemas import AiWordContent
from app.features.words.constants import REGISTER_VALUES, WORD_TERM_MAX_LEN, WordRegister

SCHEMA_VERSION = "lexora.ai-review.v1"


class AiReviewTopic(BaseModel):
    id: int
    name: str


class AiReviewPagination(BaseModel):
    page: int
    page_size: int
    total_words: int
    total_pages: int


class AiReviewAllowedValues(BaseModel):
    countability: list[str]
    part_of_speech: list[str]
    cefr_level: list[str]
    register: list[str] = Field(default_factory=lambda: list(REGISTER_VALUES))
    language: list[str]


class AiReviewWord(BaseModel):
    id: int
    term: str
    language: str
    definition: str | None
    translation_entries: list[str]
    pattern: str | None
    example_entries: list[str]
    countability: str | None
    part_of_speech: str | None
    cefr_level: str | None
    register: str | None = None
    frequency_rank: int | None
    verb_form: dict | None
    synonym_entries: list[str]
    antonym_entries: list[str]
    collocation_entries: list[str]
    confusable_entries: list[dict]
    notes: str | None
    knowledge_level: int | None


class AiReviewExportResponse(BaseModel):
    schema_version: Literal["lexora.ai-review.v1"] = SCHEMA_VERSION
    mode: Literal["enrich_existing_words_only"] = "enrich_existing_words_only"
    exported_at: datetime
    topic_id: int
    topic: AiReviewTopic
    pagination: AiReviewPagination
    allowed_values: AiReviewAllowedValues
    instructions: list[str]
    words: list[AiReviewWord]


class AiReviewImportWord(AiWordContent):
    register: WordRegister | None = None
    id: int = Field(gt=0)
    term: str = Field(min_length=1, max_length=WORD_TERM_MAX_LEN)


class AiReviewImportRequest(BaseModel):
    schema_version: Literal["lexora.ai-review.v1"] = SCHEMA_VERSION
    topic_id: int = Field(gt=0)
    exported_at: datetime | None = None
    dry_run: bool = False
    words: list[AiReviewImportWord] = Field(min_length=1, max_length=100)

    model_config = ConfigDict(extra="ignore")


class AiReviewImportResponse(BaseModel):
    topic_id: int
    topic_name: str
    dry_run: bool
    updated: int
    unchanged: int
    updated_word_ids: list[int]
