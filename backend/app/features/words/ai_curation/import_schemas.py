from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.features.languages.catalog import Language
from app.features.topics.constants import TOPIC_NAME_MAX_LEN
from app.features.words.ai_curation.schema_support import COMMON_MODEL_CONFIG, SCHEMA_VERSION
from app.features.words.ai_word_schemas import AiWordContent, JsonEntry
from app.features.words.constants import (
    BULK_WORDS_MAX,
    KNOWLEDGE_LEVEL_MAX,
    KNOWLEDGE_LEVEL_MIN,
    WORD_TERM_MAX_LEN,
    KnowledgeLevel,
    WordRegister,
)


class TopicRef(BaseModel):
    topic_id: int | None = Field(default=None, gt=0)
    client_key: str | None = Field(default=None, min_length=1, max_length=100)

    model_config = COMMON_MODEL_CONFIG

    @model_validator(mode="after")
    def validate_exactly_one(self) -> TopicRef:
        if (self.topic_id is None) == (self.client_key is None):
            raise ValueError("Exactly one of topic_id or client_key must be provided")
        return self


class CreateTopicOperation(BaseModel):
    op: Literal["create_topic"] = "create_topic"
    client_key: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=TOPIC_NAME_MAX_LEN)
    description: str | None = None
    parent_topic_id: int | None = Field(default=None, gt=0)
    is_active: bool = True

    model_config = COMMON_MODEL_CONFIG


class _WordPayloadBase(AiWordContent):
    pronunciation_ipa: str | None = Field(default=None, max_length=255)
    language: Language | None = None

    @field_validator("language")
    @classmethod
    def require_language_if_supplied(cls, value: Language | None) -> Language:
        if value is None:
            raise ValueError("language cannot be null; omit it to use the current library")
        return value


class WordUpdateV2(_WordPayloadBase):
    register: WordRegister | None = None
    id: int = Field(gt=0)
    term: str | None = Field(default=None, min_length=1, max_length=WORD_TERM_MAX_LEN)
    is_active: bool | None = None

    @model_validator(mode="after")
    def reject_explicit_nulls(self) -> WordUpdateV2:
        for field in ("term", "is_active"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null; omit it to leave it unchanged")
        return self


class WordCreateV2(_WordPayloadBase):
    register: WordRegister | None = None
    target_topic_refs: list[TopicRef] = Field(min_length=1, max_length=20)
    term: str = Field(min_length=1, max_length=WORD_TERM_MAX_LEN)
    translation_entries: list[JsonEntry] = Field(min_length=1, max_length=20)
    knowledge_level: KnowledgeLevel | None = Field(
        default=1, ge=KNOWLEDGE_LEVEL_MIN, le=KNOWLEDGE_LEVEL_MAX
    )
    is_active: bool = True


class WordReassignV2(BaseModel):
    id: int = Field(gt=0)
    term: str | None = Field(default=None, min_length=1, max_length=WORD_TERM_MAX_LEN)
    add_topic_refs: list[TopicRef] = Field(default_factory=list, max_length=20)
    remove_topic_ids: list[Annotated[int, Field(gt=0)]] = Field(default_factory=list, max_length=20)

    model_config = COMMON_MODEL_CONFIG

    @model_validator(mode="after")
    def reject_conflicting_topics(self) -> WordReassignV2:
        if any(ref.topic_id in self.remove_topic_ids for ref in self.add_topic_refs):
            raise ValueError("Cannot both add and remove the same topic")
        return self


_LEGACY_DESTINATIONS = {
    "create_new_word": ("word_creates", WordCreateV2),
    "update_existing_word": ("word_updates", WordUpdateV2),
    "reassign_word_topics": ("word_reassigns", WordReassignV2),
}


class AiCurationImportRequest(BaseModel):
    schema_version: Literal["lexora.ai-curation.v2"] = SCHEMA_VERSION
    source_topic_id: int = Field(gt=0)
    dry_run: bool = False
    strict_mode: bool = False
    exported_at: datetime | None = None
    topic_operations: list[CreateTopicOperation] = Field(default_factory=list, max_length=50)
    word_updates: list[WordUpdateV2] = Field(default_factory=list, max_length=BULK_WORDS_MAX)
    word_creates: list[WordCreateV2] = Field(default_factory=list, max_length=BULK_WORDS_MAX)
    word_reassigns: list[WordReassignV2] = Field(default_factory=list, max_length=BULK_WORDS_MAX)
    word_operations: list[dict[str, Any]] | None = Field(
        default=None, exclude=True, max_length=len(_LEGACY_DESTINATIONS) * BULK_WORDS_MAX
    )

    model_config = COMMON_MODEL_CONFIG

    @model_validator(mode="after")
    def validate_operations(self) -> AiCurationImportRequest:
        for raw in self.word_operations or ():
            operation = raw.copy()
            name = operation.pop("op", None)
            if not isinstance(name, str) or name not in _LEGACY_DESTINATIONS:
                raise ValueError(f"Unsupported legacy word operation: {name}")
            field, schema = _LEGACY_DESTINATIONS[name]
            entries = getattr(self, field)
            # Pydantic's list limits are checked before legacy operations are expanded.
            if len(entries) >= BULK_WORDS_MAX:
                raise ValueError(f"{field} cannot contain more than {BULK_WORDS_MAX} operations")
            entries.append(schema.model_validate(operation))
        self.word_operations = None
        if (
            not self.topic_operations
            and not self.word_updates
            and not self.word_creates
            and not self.word_reassigns
        ):
            raise ValueError("At least one operation must be provided")
        return self


class CreatedTopicResult(BaseModel):
    client_key: str
    id: int | None = None
    name: str
    slug: str


class AiCurationImportResponse(BaseModel):
    source_topic_id: int
    source_topic_name: str
    dry_run: bool
    created_topics: list[CreatedTopicResult]
    created_words: int
    updated_words: int
    reassigned_words: int
    unchanged: int
    created_word_ids: list[int]
    updated_word_ids: list[int]
    reassigned_word_ids: list[int]
