from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from app.features.languages.catalog import Language, TranslationLanguage
from app.features.topics.constants import TOPIC_NAME_MAX_LEN
from app.features.words.constants import (
    BULK_WORDS_MAX,
    KNOWLEDGE_LEVEL_MAX,
    KNOWLEDGE_LEVEL_MIN,
    WORD_TERM_MAX_LEN,
    CefrLevel,
    Countability,
    KnowledgeLevel,
    ProgressSource,
    WordRegister,
)
from app.features.words.enrichment import (
    EXAMPLE_TARGET_COUNT,
    example_enrichment_status,
    needs_example_enrichment,
    visible_topic_ids,
)
from app.features.words.enrichment import (
    example_count as count_examples,
)

if TYPE_CHECKING:
    from app.features.words.model import Word


# ── Nested schemas for entry tables ──

class VerbFormData(BaseModel):
    past_simple: str | None = Field(default=None, max_length=255)
    past_participle: str | None = Field(default=None, max_length=255)
    present_participle: str | None = Field(default=None, max_length=255)
    third_person: str | None = Field(default=None, max_length=255)

    model_config = ConfigDict(extra="forbid")


class ConfusableEntry(BaseModel):
    value: str = Field(min_length=1)
    explanation: str | None = None

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


def _unique_confusables(entries: list[ConfusableEntry]) -> list[ConfusableEntry]:
    if len({entry.value.casefold() for entry in entries}) != len(entries):
        raise ValueError("Confusable words must be unique")
    return entries


ConfusableEntries = Annotated[list[ConfusableEntry], AfterValidator(_unique_confusables)]
PositiveId = Annotated[int, Field(gt=0)]


# ── Create ──

class WordCreate(BaseModel):
    topic_ids: list[PositiveId] = Field(min_length=1)
    term: str = Field(min_length=1, max_length=WORD_TERM_MAX_LEN)
    language: Language = "en"
    translation_language: TranslationLanguage = "ru"
    transliteration: str | None = None
    definition: str | None = None
    pronunciation_ipa: str | None = Field(default=None, max_length=255)
    pronunciation_audio_url: str | None = Field(default=None, max_length=512)
    image_url: str | None = Field(default=None, max_length=512)
    part_of_speech: str | None = None
    cefr_level: CefrLevel | None = None
    register: WordRegister | None = None
    countability: Countability | None = None
    frequency_rank: int | None = Field(default=None, ge=1)
    knowledge_level: KnowledgeLevel | None = Field(default=None, ge=KNOWLEDGE_LEVEL_MIN, le=KNOWLEDGE_LEVEL_MAX)
    pattern: str | None = None
    notes: str | None = None
    is_active: bool = True
    source: str = Field(default="manual", pattern=r"^(manual|import|start1s.{3})$")
    translation_entries: list[str] | None = None
    example_entries: list[str] | None = None
    synonym_entries: list[str] | None = None
    antonym_entries: list[str] | None = None
    collocation_entries: list[str] | None = None
    confusable_entries: ConfusableEntries | None = None
    verb_form: VerbFormData | None = None

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


# ── Update ──

class WordUpdate(BaseModel):
    is_favorite: bool | None = None
    topic_ids: list[PositiveId] | None = Field(default=None, min_length=1)
    term: str | None = Field(default=None, min_length=1, max_length=WORD_TERM_MAX_LEN)
    language: Language | None = None
    translation_language: TranslationLanguage = "ru"
    transliteration: str | None = None
    definition: str | None = None
    pronunciation_ipa: str | None = Field(default=None, max_length=255)
    pronunciation_audio_url: str | None = Field(default=None, max_length=512)
    image_url: str | None = Field(default=None, max_length=512)
    part_of_speech: str | None = None
    cefr_level: CefrLevel | None = None
    register: WordRegister | None = None
    countability: Countability | None = None
    frequency_rank: int | None = Field(default=None, ge=1)
    knowledge_level: KnowledgeLevel | None = Field(default=None, ge=KNOWLEDGE_LEVEL_MIN, le=KNOWLEDGE_LEVEL_MAX)
    pattern: str | None = None
    notes: str | None = None
    is_active: bool | None = None
    progress_source: ProgressSource | None = None
    translation_entries: list[str] | None = None
    example_entries: list[str] | None = None
    synonym_entries: list[str] | None = None
    antonym_entries: list[str] | None = None
    collocation_entries: list[str] | None = None
    confusable_entries: ConfusableEntries | None = None
    verb_form: VerbFormData | None = None

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @model_validator(mode="after")
    def reject_explicit_nulls(self) -> WordUpdate:
        for field in ("topic_ids", "term", "language", "is_active", "is_favorite"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null; omit it to leave it unchanged")
        return self


# ── Response ──

class VerbFormResponse(BaseModel):
    past_simple: str | None = None
    past_participle: str | None = None
    present_participle: str | None = None
    third_person: str | None = None


class ConfusableResponse(BaseModel):
    value: str
    explanation: str | None = None


class WordResponse(BaseModel):
    is_favorite: bool = False
    id: int
    topic_ids: list[int]
    term: str
    language: str
    transliteration: str | None = None
    pronunciation_easy: str | None = None
    pronunciation_note_ru: str | None = None
    translation_groups: dict[str, list[str]] = Field(default_factory=dict)
    explanation_groups: dict[str, dict[str, str | None]] = Field(default_factory=dict)
    definition: str | None
    pronunciation_ipa: str | None
    pronunciation_audio_url: str | None
    image_url: str | None
    part_of_speech: str | None
    cefr_level: str | None
    register: str | None = None
    countability: str | None
    frequency_rank: int | None
    knowledge_level: int | None
    pattern: str | None
    notes: str | None
    is_active: bool
    verb_form: VerbFormResponse | None = None
    translation_entries: list[str] = Field(default_factory=list)
    example_entries: list[str] = Field(default_factory=list)
    example_count: int
    example_target_count: int
    example_status: Literal["missing", "partial", "complete"]
    needs_example_enrichment: bool
    synonym_entries: list[str] = Field(default_factory=list)
    antonym_entries: list[str] = Field(default_factory=list)
    collocation_entries: list[str] = Field(default_factory=list)
    confusable_entries: list[ConfusableResponse] = Field(default_factory=list)
    deleted_at: datetime | None = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

    @classmethod
    def from_word(cls, word: Word) -> WordResponse:
        ec = count_examples(word)
        vf = word.verb_form
        groups: dict[str, list[str]] = {}
        for item in getattr(word, "translation_items", []):
            groups.setdefault(getattr(item, "language", None) or "ru", []).append(item.value)
        return cls(
            is_favorite=bool(getattr(word, "is_favorite", False)),
            id=word.id,
            topic_ids=visible_topic_ids(word),
            term=word.term,
            language=word.language,
            transliteration=getattr(word, "transliteration", None),
            pronunciation_easy=getattr(word, "pronunciation_easy", None),
            pronunciation_note_ru=getattr(word, "pronunciation_note_ru", None),
            translation_groups=groups,
            explanation_groups={"ru": {"definition": word.definition, "notes": word.notes}, **(getattr(word, "explanation_groups", None) or {})},
            definition=word.definition,
            pronunciation_ipa=word.pronunciation_ipa,
            pronunciation_audio_url=word.pronunciation_audio_url,
            image_url=word.image_url,
            part_of_speech=word.part_of_speech.name if word.part_of_speech else None,
            cefr_level=word.cefr_level,
            register=word.register,
            countability=word.countability,
            frequency_rank=word.frequency_rank,
            knowledge_level=word.knowledge_level,
            pattern=word.pattern,
            notes=word.notes,
            is_active=word.is_active,
            verb_form=VerbFormResponse(
                past_simple=vf.past_simple,
                past_participle=vf.past_participle,
                present_participle=vf.present_participle,
                third_person=vf.third_person,
            ) if vf else None,
            translation_entries=groups.get("ru", []),
            example_entries=[item.value for item in getattr(word, "example_items", [])],
            example_count=ec,
            example_target_count=EXAMPLE_TARGET_COUNT,
            example_status=example_enrichment_status(ec),
            needs_example_enrichment=needs_example_enrichment(word),
            synonym_entries=[item.value for item in getattr(word, "synonym_items", [])],
            antonym_entries=[item.value for item in getattr(word, "antonym_items", [])],
            collocation_entries=[item.value for item in getattr(word, "collocation_items", [])],
            confusable_entries=[
                ConfusableResponse(value=item.value, explanation=item.explanation)
                for item in getattr(word, "confusable_items", [])
            ],
            deleted_at=word.deleted_at,
            created_at=word.created_at,
            updated_at=word.updated_at,
        )


# ── Bulk import ──

class WordInput(BaseModel):
    """Word data for bulk import — no topic_id, comes from WordBulkCreate."""
    term: str = Field(min_length=1, max_length=WORD_TERM_MAX_LEN)
    language: Language = "en"
    translation_language: TranslationLanguage = "ru"
    transliteration: str | None = None
    definition: str | None = None
    pronunciation_ipa: str | None = Field(default=None, max_length=255)
    part_of_speech: str | None = None
    cefr_level: CefrLevel | None = None
    register: WordRegister | None = None
    countability: Countability | None = None
    frequency_rank: int | None = Field(default=None, ge=1)
    knowledge_level: KnowledgeLevel | None = Field(default=1, ge=KNOWLEDGE_LEVEL_MIN, le=KNOWLEDGE_LEVEL_MAX)
    pattern: str | None = None
    notes: str | None = None
    translation_entries: list[str] | None = None
    example_entries: list[str] | None = None
    verb_form: VerbFormData | None = None

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class WordBulkCreate(BaseModel):
    topic_name: str = Field(min_length=1, max_length=TOPIC_NAME_MAX_LEN)
    words: list[WordInput] = Field(min_length=1, max_length=BULK_WORDS_MAX)

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class BulkImportResponse(BaseModel):
    topic_id: int
    topic_name: str
    added: int
    skipped: int
    added_terms: list[str]
    skipped_terms: list[str]


class WordKnowledgeSummary(BaseModel):
    total: int
    scope_total: int
    level_counts: dict[int, int]


class WordListResponse(BaseModel):
    words: list[WordResponse]
    total: int
    page: int
    page_size: int
    total_pages: int
    ordered_ids: list[int] | None = None


class BatchUpdateRequest(BaseModel):
    word_ids: list[PositiveId] = Field(min_length=1)
    knowledge_level: KnowledgeLevel | None = Field(default=None, ge=KNOWLEDGE_LEVEL_MIN, le=KNOWLEDGE_LEVEL_MAX)
    add_topic_ids: list[PositiveId] | None = None
    remove_topic_ids: list[PositiveId] | None = None

    model_config = ConfigDict(extra="forbid")

    @model_validator(mode="after")
    def validate_actions(self) -> BatchUpdateRequest:
        if self.knowledge_level is None and not self.add_topic_ids and not self.remove_topic_ids:
            raise ValueError("A rating or a topic change is required")
        if set(self.add_topic_ids or ()).intersection(self.remove_topic_ids or ()):
            raise ValueError("Cannot both add and remove the same topic")
        return self


class BatchUpdateResponse(BaseModel):
    updated: int


class WorkbookImportSheetSummary(BaseModel):
    sheet_name: str
    topic_name: str
    created: int
    updated: int
    skipped: int = 0


class WorkbookImportResponse(BaseModel):
    created: int
    updated: int
    skipped: int
    sheets: list[WorkbookImportSheetSummary]
