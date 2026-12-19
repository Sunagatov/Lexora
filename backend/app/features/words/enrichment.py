from __future__ import annotations

from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from app.features.words.model import Word

EXAMPLE_TARGET_COUNT = 3
ExampleEnrichmentStatus = Literal["missing", "partial", "complete"]


def visible_topic_ids(word: Word) -> list[int]:
    return [
        topic.id
        for topic in word.topics
        if topic.deleted_at is None and getattr(topic, "language", word.language) == word.language
    ]


def example_count(word: object) -> int:
    items = getattr(word, "example_items", None) or []
    return sum(1 for item in items if item.value.strip())


def example_enrichment_status(count: int) -> ExampleEnrichmentStatus:
    if count <= 0:
        return "missing"
    if count < EXAMPLE_TARGET_COUNT:
        return "partial"
    return "complete"


def needs_example_enrichment(word: object) -> bool:
    return example_count(word) < EXAMPLE_TARGET_COUNT


def clean_word_entries(entries: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in entries:
        value = raw.strip()
        if not value:
            continue
        key = value.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append(value)
    return result
