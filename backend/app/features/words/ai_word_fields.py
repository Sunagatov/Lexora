"""Fields shared by the Russian-translation AI review and curation formats."""

from app.features.words.ai_word_schemas import AiWordContent
from app.features.words.constants import PROGRESS_SOURCE_JSON_IMPORT
from app.features.words.model import Word
from app.features.words.schemas import WordUpdate


def build_word_patch(word: Word, op: AiWordContent) -> WordUpdate | None:
    # The term is an identity guard, never a rename. Avoid replacing unchanged child rows.
    changes = {}
    for field, value in op.model_dump(exclude_unset=True, exclude={"id", "term"}).items():
        if field.endswith("_entries") and value is None:
            value = []
        if value != _current_value(word, field):
            changes[field] = value
    if not changes:
        return None
    return WordUpdate(**changes, progress_source=PROGRESS_SOURCE_JSON_IMPORT)


def _current_value(word: Word, field: str):
    if field == "translation_entries":
        return [
            item.value
            for item in getattr(word, "translation_items", [])
            if (getattr(item, "language", None) or "ru") == "ru"
        ]
    if field == "example_entries":
        return [item.value for item in getattr(word, "example_items", [])]
    if field == "synonym_entries":
        return [item.value for item in getattr(word, "synonym_items", [])]
    if field == "antonym_entries":
        return [item.value for item in getattr(word, "antonym_items", [])]
    if field == "collocation_entries":
        return [item.value for item in getattr(word, "collocation_items", [])]
    if field == "part_of_speech":
        pos = word.part_of_speech
        return pos.name if pos else None
    return getattr(word, field, None)


def export_word_fields(word: Word) -> dict[str, object]:
    vf = word.verb_form
    return {
        "id": word.id,
        "term": word.term,
        "language": word.language,
        "definition": word.definition,
        "translation_entries": _current_value(word, "translation_entries"),
        "pattern": word.pattern,
        "example_entries": _current_value(word, "example_entries"),
        "countability": word.countability,
        "part_of_speech": _current_value(word, "part_of_speech"),
        "cefr_level": word.cefr_level,
        "register": word.register,
        "frequency_rank": word.frequency_rank,
        "verb_form": {
            "past_simple": vf.past_simple,
            "past_participle": vf.past_participle,
            "present_participle": vf.present_participle,
            "third_person": vf.third_person,
        }
        if vf
        else None,
        "synonym_entries": _current_value(word, "synonym_entries"),
        "antonym_entries": _current_value(word, "antonym_entries"),
        "collocation_entries": _current_value(word, "collocation_entries"),
        "confusable_entries": [
            {"value": item.value, "explanation": item.explanation}
            for item in getattr(word, "confusable_items", [])
        ],
        "notes": word.notes,
        "knowledge_level": word.knowledge_level,
    }
