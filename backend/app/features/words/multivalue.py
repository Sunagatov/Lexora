"""Clean word entries and synchronise ordered child rows."""

from __future__ import annotations

import re

from sqlalchemy.orm import Session

from app.features.words.enrichment import clean_word_entries
from app.features.words.model import (
    Word,
    WordAntonym,
    WordCollocation,
    WordConfusable,
    WordExample,
    WordSynonym,
    WordTranslation,
    WordVerbForm,
)
from app.features.words.schemas import WordCreate, WordUpdate


def sync_word_multivalue_fields(
    word: Word,
    translations_text: str | None,
    translation_entries: list[str] | None,
    example_text: str | None,
    example_entries: list[str] | None,
) -> None:
    """Sync translation_items and example_items from entry lists."""
    resolved_translations = clean_word_entries(translation_entries or _split(translations_text))
    resolved_examples = clean_word_entries(example_entries or _split(example_text))

    word.translation_items = [
        WordTranslation(position=i, value=v) for i, v in enumerate(resolved_translations)
    ]
    word.example_items = [WordExample(position=i, value=v) for i, v in enumerate(resolved_examples)]


def _split(text: str | None) -> list[str]:
    if not text or not text.strip():
        return []
    return [p.strip() for p in re.split(r"(?:\r?\n|;)+", text) if p.strip()]


_ENTRY_MODELS = {
    "translation": WordTranslation,
    "example": WordExample,
    "synonym": WordSynonym,
    "antonym": WordAntonym,
    "collocation": WordCollocation,
    "confusable": WordConfusable,
}


def sync_word_entries(db: Session, word: Word, payload: WordCreate | WordUpdate) -> None:
    """Keep links for retained values and leave other translation languages untouched."""
    replacements = {}
    for kind, model in _ENTRY_MODELS.items():
        field = f"{kind}_entries"
        if field not in payload.model_fields_set:
            continue
        attribute = f"{kind}_items"
        current = list(getattr(word, attribute, ()))
        keep = []
        if kind == "translation":
            keep = [item for item in current if item.language != payload.translation_language]
            current = [item for item in current if item.language == payload.translation_language]

        if kind == "confusable":
            entries = [
                (entry.value, entry.explanation) for entry in payload.confusable_entries or ()
            ]
        else:
            entries = [(value, None) for value in clean_word_entries(getattr(payload, field) or [])]
        if entries == [(item.value, getattr(item, "explanation", None)) for item in current]:
            continue

        targets = {
            item.value.casefold(): item.target_word_id
            for item in current
            if getattr(item, "target_word_id", None) is not None
        }
        rows = []
        for position, (value, explanation) in enumerate(entries):
            row = model(position=position, value=value)
            if kind == "translation":
                row.language = payload.translation_language
            if kind == "confusable":
                row.explanation = explanation
            if value.casefold() in targets:
                row.target_word_id = targets[value.casefold()]
            rows.append(row)
        setattr(word, attribute, keep)
        replacements[attribute] = keep + rows

    # Free unique positions before inserting replacements, once for all changed lists.
    if replacements and isinstance(payload, WordUpdate):
        db.flush()
    for attribute, rows in replacements.items():
        setattr(word, attribute, rows)

    if "verb_form" in payload.model_fields_set:
        if payload.verb_form is None:
            word.verb_form = None
        else:
            values = payload.verb_form.model_dump()
            if word.verb_form is None:
                word.verb_form = WordVerbForm(**values)
            else:
                for field, value in values.items():
                    setattr(word.verb_form, field, value)
