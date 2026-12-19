from app.features.words.workbook.workbook_styling import (
    COUNTABILITY_ALIASES,
    COUNTABILITY_VALUES,
    EXPORT_COLUMNS,
    EXTRA_EMPTY_ROWS,
    LISTS_SHEET_NAME,
    META_SHEET_NAME,
    PART_OF_SPEECH_VALUES,
    _add_dynamic_row_colors,
    _add_validations,
    _apply_base_styling,
    _create_lists_sheet,
    _create_meta_sheet,
    _safe_sheet_title,
    _set_column_widths,
)

__all__ = [
    "COUNTABILITY_ALIASES",
    "COUNTABILITY_VALUES",
    "EXPORT_COLUMNS",
    "EXTRA_EMPTY_ROWS",
    "HEADER_ALIASES",
    "LISTS_SHEET_NAME",
    "MAX_WORKBOOK_BYTES",
    "META_SHEET_NAME",
    "PART_OF_SPEECH_VALUES",
    "PRONUNCIATION_COLUMNS",
    "InvalidWorkbookError",
    "_add_dynamic_row_colors",
    "_add_validations",
    "_apply_base_styling",
    "_create_lists_sheet",
    "_create_meta_sheet",
    "_safe_sheet_title",
    "_set_column_widths",
]

MAX_WORKBOOK_BYTES = 10 * 1024 * 1024

PRONUNCIATION_COLUMNS = [
    ("transliteration", "Pinyin / transliteration"),
    ("pronunciation_ipa", "Pronunciation (IPA)"),
    ("pronunciation_easy", "Russian reading hint"),
    ("pronunciation_note_ru", "Pronunciation note (RU)"),
    ("pronunciation_audio_url", "Pronunciation audio URL"),
]

HEADER_ALIASES: dict[str, set[str]] = {
    "transliteration": {"pinyin / transliteration", "pinyin", "transliteration"},
    "pronunciation_ipa": {"pronunciation (ipa)", "ipa"},
    "pronunciation_easy": {"russian reading hint", "pronunciation_easy"},
    "pronunciation_note_ru": {"pronunciation note (ru)", "pronunciation_note_ru"},
    "pronunciation_audio_url": {"pronunciation audio url", "pronunciation_audio_url"},
    "topics": {"topics", "topic names"},
    "topic_ids": {"topic ids"},
    "knowledge_level": {"knowledge", "level"},
    "term": {"word", "term", "base form", "phrase"},
    "translations": {
        "russian translations",
        "translations",
        "translation",
        "russian translation",
    },
    "pattern": {
        "typical prepositions / patterns",
        "pattern",
        "patterns",
        "prepositions / patterns",
        "typical position / usage",
    },
    "examples": {"examples (en + ru)", "examples", "example", "example (en+ru)"},
    "countability": {"countability"},
    "part_of_speech": {"part of speech", "pos"},
    "notes": {"notes", "note", "meaning / usage note"},
    "word_id": {"word id", "id"},
    "definition": {"definition"},
    "cefr_level": {"cefr", "cefr level"},
    "register": {"register"},
}


class InvalidWorkbookError(Exception):
    pass
