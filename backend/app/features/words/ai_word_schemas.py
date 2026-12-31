"""Input fields shared by AI review v1 and curation v2."""

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.features.words.constants import (
    COUNTABILITY_VALUES,
    KNOWLEDGE_LEVEL_MAX,
    KNOWLEDGE_LEVEL_MIN,
    PART_OF_SPEECH_VALUES,
    CefrLevel,
    KnowledgeLevel,
)
from app.features.words.enrichment import clean_word_entries

JsonEntry = Annotated[str, Field(min_length=1, max_length=1000)]


class AiWordContent(BaseModel):
    translation_entries: list[JsonEntry] | None = Field(default=None, max_length=20)
    pattern: str | None = Field(default=None, max_length=2000)
    example_entries: list[JsonEntry] | None = Field(default=None, max_length=20)
    countability: str | None = None
    part_of_speech: str | None = None
    cefr_level: CefrLevel | None = None
    # Declare register on each concrete input. Inheritance picks up the metaclass method as its default.
    frequency_rank: int | None = Field(default=None, ge=1)
    definition: str | None = None
    synonym_entries: list[JsonEntry] | None = Field(default=None, max_length=20)
    antonym_entries: list[JsonEntry] | None = Field(default=None, max_length=20)
    collocation_entries: list[JsonEntry] | None = Field(default=None, max_length=20)
    notes: str | None = Field(default=None, max_length=4000)
    knowledge_level: KnowledgeLevel | None = Field(
        default=None, ge=KNOWLEDGE_LEVEL_MIN, le=KNOWLEDGE_LEVEL_MAX
    )

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("countability")
    @classmethod
    def validate_countability(cls, value: str | None) -> str | None:
        if value in (None, ""):
            return None
        if value not in COUNTABILITY_VALUES:
            raise ValueError(f"countability must be one of: {', '.join(COUNTABILITY_VALUES)}")
        return value

    @field_validator("part_of_speech")
    @classmethod
    def validate_part_of_speech(cls, value: str | None) -> str | None:
        if value in (None, ""):
            return None
        if value not in PART_OF_SPEECH_VALUES:
            raise ValueError(f"part_of_speech must be one of: {', '.join(PART_OF_SPEECH_VALUES)}")
        return value

    @field_validator(
        "translation_entries",
        "example_entries",
        "synonym_entries",
        "antonym_entries",
        "collocation_entries",
    )
    @classmethod
    def clean_entries(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else clean_word_entries(value)
