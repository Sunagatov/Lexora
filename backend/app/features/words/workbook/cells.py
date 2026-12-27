from __future__ import annotations

import re

from app.features.words.constants import PART_OF_SPEECH_VALUES
from app.features.words.workbook.format import (
    COUNTABILITY_ALIASES,
    COUNTABILITY_VALUES,
    HEADER_ALIASES,
    META_SHEET_NAME,
    InvalidWorkbookError,
)


def _validate_part_of_speech(value: str | None, sheet_name: str, row_idx: int) -> str | None:
    normalized = value.strip().lower() if value and value.strip() else None
    if normalized is not None and normalized not in PART_OF_SPEECH_VALUES:
        allowed = ", ".join(PART_OF_SPEECH_VALUES)
        raise InvalidWorkbookError(
            f"{sheet_name}, row {row_idx}: part of speech must be blank or one of: {allowed}"
        )
    return normalized


def _normalize_header(value: str | None) -> str:
    if value is None:
        return ""
    return re.sub(r"\s+", " ", value.strip().lower())


def _header_map(values, *, topics: bool = False) -> dict[str, int]:
    """Map recognized column names to one-based indexes for both XLSX readers."""
    result = {}
    for index, raw in enumerate(values, 1):
        name = _normalize_header(str(raw) if raw is not None else "")
        if topics:
            canonical = name if name in {"topic", "topic id", "parent id", "description"} else None
        else:
            canonical = next(
                (key for key, aliases in HEADER_ALIASES.items() if name in aliases), None
            )
        if canonical is None:
            continue
        if canonical in result:
            raise InvalidWorkbookError(f"Duplicate column: {name}")
        result[canonical] = index
    return result


def _build_header_map(ws) -> dict[str, int]:
    return _header_map(next(ws.iter_rows(max_row=1, values_only=True), ()))


def _read_str(ws, row_idx: int, column_idx: int | None) -> str | None:
    if column_idx is None:
        return None
    value = ws.cell(row=row_idx, column=column_idx).value
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _validate_max_length(
    value: str | None,
    max_len: int,
    label: str,
    sheet_name: str,
    row_idx: int,
) -> str | None:
    if value is not None and len(value) > max_len:
        raise InvalidWorkbookError(
            f"{sheet_name}, row {row_idx}: {label} must be at most {max_len} characters"
        )
    return value


def _read_optional_int(
    ws, row_idx: int, column_idx: int | None, label: str, sheet_name: str
) -> int | None:
    if column_idx is None:
        return None
    raw = ws.cell(row=row_idx, column=column_idx).value
    return _parse_optional_int(raw, label, sheet_name, row_idx)


def _parse_optional_int(raw, label: str, sheet_name: str, row_idx: int) -> int | None:
    if raw is None or str(raw).strip() == "":
        return None
    try:
        if (
            isinstance(raw, bool)
            or (isinstance(raw, float) and not raw.is_integer())
            or (isinstance(raw, str) and not raw.strip().isdecimal())
        ):
            raise ValueError("Expected a whole number")
        return int(raw)
    except (TypeError, ValueError, OverflowError) as exc:
        raise InvalidWorkbookError(
            f"{sheet_name}, row {row_idx}: invalid {label} value '{raw}'"
        ) from exc


def _split_translation_cell(value: str | None) -> list[str]:
    if value is None:
        return []
    text = value.strip()
    if not text:
        return []
    if "\n" in text or ";" in text:
        parts = re.split(r"(?:\r?\n|;)+", text)
        return [part.strip() for part in parts if part and part.strip()]
    return [text]


def _ordered_unique(values: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        value = value.strip()
        if value and value.casefold() not in seen:
            seen.add(value.casefold())
            result.append(value)
    return result


def _split_examples_cell(
    value: str | None, *, grouped: bool = False, source_language: str = "en"
) -> list[str]:
    """Keep each native sentence with its Russian and English translations."""
    paragraphs = re.split(r"\n\s*\n", value or "")
    if len(paragraphs) > 1:
        return _ordered_unique(
            [
                example
                for block in paragraphs
                for example in _split_examples_cell(
                    block, grouped=True, source_language=source_language
                )
            ]
        )
    lines = [line.strip() for line in (value or "").splitlines() if line.strip()]
    labels = r"EN|RU|ZH|ES|DE|TR|TT|AR|FR|PT"
    # English source + Russian translation + an English gloss is one saved block.
    if (
        len(lines) == 3
        and all(
            re.match(rf"^{label}:\s*\S", line, re.IGNORECASE)
            for line, label in zip(lines, ("EN", "RU", "EN"))
        )
        and (grouped or lines[0][3:].strip() == lines[2][3:].strip())
    ):
        return ["\n".join(lines)]

    def unlabelled_translation(line: str) -> bool:
        return (
            source_language not in {"ru", "tt"}
            and bool(re.search("[А-Яа-яЁё]", line))
            and not re.search("[A-Za-z]", line)
        )

    if not any(re.match(rf"^({labels}):", line, re.IGNORECASE) for line in lines):
        if any(unlabelled_translation(line) for line in lines):
            raise InvalidWorkbookError("Unlabelled Russian example; use EN: / RU: pairs")
        return _ordered_unique(lines)
    result: list[str] = []
    block: list[str] = []
    source: str | None = None
    seen: set[str] = set()
    for line in lines:
        match = re.match(rf"^({labels}):\s*(.+)$", line, re.IGNORECASE)
        if not match:
            if re.match(rf"^({labels}):", line, re.IGNORECASE):
                raise InvalidWorkbookError("EN: / RU: example lines must not be empty")
            if unlabelled_translation(line):
                raise InvalidWorkbookError("Unlabelled Russian example; use EN: / RU: pairs")
            if block:
                result.append("\n".join(block))
                block, source, seen = [], None, set()
            result.append(line)
            continue
        language, sentence = match.groups()
        language = language.upper()
        is_translation = (
            language in ("RU", "EN") and source and language != source and language not in seen
        )
        if is_translation:
            block.append(f"{language}: {sentence}")
            seen.add(language)
        else:
            if language == "RU" and source_language != "ru":
                raise InvalidWorkbookError("RU example has no preceding source example")
            if block:
                result.append("\n".join(block))
            block, source, seen = [f"{language}: {sentence}"], language, {language}
    if block:
        result.append("\n".join(block))
    return _ordered_unique(result)


def _normalize_countability(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized:
        return None
    return COUNTABILITY_ALIASES.get(normalized.casefold(), normalized)


def _validate_countability(value: str | None, sheet_name: str, row_idx: int) -> str | None:
    normalized = _normalize_countability(value)
    if normalized is not None and normalized not in COUNTABILITY_VALUES:
        allowed = ", ".join(COUNTABILITY_VALUES)
        raise InvalidWorkbookError(
            f"{sheet_name}, row {row_idx}: countability must be blank or one of: {allowed}"
        )
    return normalized


def _read_meta_topic_names(workbook) -> dict[str, str]:
    if META_SHEET_NAME not in workbook.sheetnames:
        return {}

    ws = workbook[META_SHEET_NAME]
    result: dict[str, str] = {}
    for row_idx in range(2, ws.max_row + 1):
        sheet_name = _read_str(ws, row_idx, 1)
        topic_name = _read_str(ws, row_idx, 3)
        if sheet_name and topic_name:
            result[sheet_name] = topic_name
    return result


def _read_meta_topic_refs(workbook) -> dict[str, tuple[int | None, str | None]]:
    if META_SHEET_NAME not in workbook.sheetnames:
        return {}

    ws = workbook[META_SHEET_NAME]
    result: dict[str, tuple[int | None, str | None]] = {}
    for row_idx in range(2, ws.max_row + 1):
        sheet_name = _read_str(ws, row_idx, 1)
        topic_id = _read_optional_int(ws, row_idx, 2, "topic id", META_SHEET_NAME)
        topic_name = _read_str(ws, row_idx, 3)
        if sheet_name:
            result[sheet_name] = (topic_id, topic_name)
    return result
