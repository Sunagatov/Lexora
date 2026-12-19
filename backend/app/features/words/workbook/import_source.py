"""Parse both topic-based exports and a flat Words/Topics workbook, without writes."""

import re
from hashlib import sha256
from io import BytesIO
from itertools import islice
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from openpyxl import load_workbook

from app.features.languages.catalog import LANGUAGES
from app.features.topics.constants import TOPIC_NAME_MAX_LEN
from app.features.words.constants import CEFR_LEVELS, REGISTER_VALUES, WORD_TERM_MAX_LEN
from app.features.words.workbook.cells import (
    _header_map,
    _ordered_unique,
    _parse_optional_int,
    _split_examples_cell,
    _split_translation_cell,
    _validate_countability,
)
from app.features.words.workbook.format import (
    LISTS_SHEET_NAME,
    MAX_WORKBOOK_BYTES,
    META_SHEET_NAME,
    PRONUNCIATION_COLUMNS,
    InvalidWorkbookError,
)
from app.features.words.workbook.import_rules import _validate_part_of_speech
from app.features.words.workbook.language import LANGUAGE_SHEET
from app.features.words.workbook.sync_rows import POS_ALIASES

MAX_IMPORT_ROWS = 50_000
ENTRY_SEPARATORS = {"translations": "\n", "examples": "\n\n"}


def issue(sheet: str, row: int, message: str) -> dict:
    return {"sheet": sheet, "row": row, "message": message}


def split_refs(value: str | None) -> list[str]:
    return _ordered_unique(re.split(r"[;\n]+", value or ""))


def read_import_source(content: bytes, *, language: str = "en") -> dict:
    if len(content) > MAX_WORKBOOK_BYTES:
        raise InvalidWorkbookError("Workbook is too large; maximum size is 10 MB")
    try:
        book = load_workbook(BytesIO(content), read_only=True, keep_links=False)
    except Exception as exc:
        raise InvalidWorkbookError("Failed to read XLSX workbook") from exc
    source = {
        "sha256": sha256(content).hexdigest(),
        "rows": [],
        "topics": [],
        "errors": [],
        "warnings": [],
    }
    try:
        _read_sheets(book, source, language)
        if not source["rows"] and not source["errors"]:
            source["errors"].append(issue("", 0, "No vocabulary rows found"))
        return source
    except (BadZipFile, ParseError, ValueError, IndexError, OverflowError) as exc:
        # Read-only sheets are parsed lazily, after load_workbook has returned.
        raise InvalidWorkbookError("Failed to read XLSX worksheet") from exc
    finally:
        book.close()


def _read_sheets(book, source: dict, language: str) -> None:
    # Some XLSX writers omit dimensions or report only A1. Check the stream itself.
    remaining = MAX_IMPORT_ROWS
    limit_error = "Workbook exceeds the 50,000-row limit; remove unused formatted rows"
    if sum(ws.max_row or 0 for ws in book if ws.title != LISTS_SHEET_NAME) > remaining:
        raise InvalidWorkbookError(limit_error)

    def rows(ws):
        nonlocal remaining
        ws.reset_dimensions()
        for number, cells in enumerate(ws.iter_rows(), 1):
            remaining -= 1
            if remaining < 0:
                raise InvalidWorkbookError(limit_error)
            if len(cells) > 50:
                source["errors"].append(
                    issue(ws.title, number, "Too many columns; remove unused formatted columns")
                )
                return
            if any(cell.data_type == "f" for cell in cells):
                source["errors"].append(
                    issue(
                        ws.title,
                        number,
                        "Formula cells are not accepted; paste their values instead",
                    )
                )
                yield ()
            else:
                yield tuple(cell.value for cell in cells)

    if LANGUAGE_SHEET in book:
        metadata = list(islice(rows(book[LANGUAGE_SHEET]), 3))
        context = dict(row for row in metadata if len(row) == 2)
        if (
            len(metadata) != 2
            or context.get("language") not in LANGUAGES
            or context.get("translation_language") not in ("ru", "en")
        ):
            source["errors"].append(issue(LANGUAGE_SHEET, 0, "Invalid workbook language metadata"))
        else:
            source["language_context"] = context
            language = context["language"]

    meta = {}
    if META_SHEET_NAME in book:
        records = rows(book[META_SHEET_NAME])
        next(records, None)
        for number, values in enumerate(records, 2):
            if not values or not values[0]:
                continue
            name = str(values[0])
            if len(values) < 2 or values[1] is None:
                source["errors"].append(
                    issue(META_SHEET_NAME, number, f"Missing topic ID for {name}")
                )
            elif name in meta:
                source["errors"].append(
                    issue(META_SHEET_NAME, number, f"Duplicate topic metadata: {name}")
                )
            else:
                meta[name] = values[1]

    for ws in book:
        if ws.sheet_state != "visible" or ws.title in {
            LISTS_SHEET_NAME,
            META_SHEET_NAME,
            LANGUAGE_SHEET,
        }:
            continue
        records = rows(ws)
        _read_table(ws.title, records, source, meta, language)


def _read_table(title: str, records, source: dict, meta: dict, language: str) -> None:
    first = next(records, ())
    try:
        headers = _header_map(first)
        topics = title == "Topics" and "term" not in headers
        if topics:
            headers = _header_map(first, topics=True)
            if "topic" not in headers:
                raise InvalidWorkbookError("Topics sheet requires a Topic column")
        elif "term" not in headers:
            raise InvalidWorkbookError("Missing Word column")
    except InvalidWorkbookError as exc:
        source["errors"].append(issue(title, 1, str(exc)))
        return
    for number, cells in enumerate(records, 2):
        values = {
            name: cells[index - 1] if index <= len(cells) else None
            for name, index in headers.items()
        }
        if not any(_text(value) for value in values.values()):
            continue
        try:
            if topics:
                row = _parse_topic(values)
                destination = source["topics"]
            else:
                row = _parse_row(values, language)
                row["topic_refs"] = _topic_refs(values, title, meta)
                destination = source["rows"]
            destination.append({**row, "sheet": title, "row": number})
        except (InvalidWorkbookError, ValueError) as exc:
            source["errors"].append(issue(title, number, str(exc)))


def _topic_refs(values: dict, title: str, meta: dict) -> list[str]:
    if "topic_ids" not in values and "topics" not in values:
        return ["id:" + str(meta[title])] if title in meta else ["name:" + title]
    refs = ["id:" + value for value in split_refs(_text(values.get("topic_ids")))]
    refs.extend("name:" + value for value in split_refs(_text(values.get("topics"))))
    if not refs:
        raise InvalidWorkbookError("At least one topic is required; fill Topic IDs or Topics")
    return refs


def _text(value) -> str | None:
    return str(value).strip() or None if value is not None else None


def _integer(value, label: str) -> int | None:
    result = _parse_optional_int(value, label, "Workbook", 0)
    if result is not None and result < 1:
        raise InvalidWorkbookError(f"{label} must be a positive integer")
    return result


def _parse_row(values: dict, language: str) -> dict:
    term = _text(values.get("term"))
    if not term or len(term) > WORD_TERM_MAX_LEN:
        raise InvalidWorkbookError(f"Word must contain 1 to {WORD_TERM_MAX_LEN} characters")
    fields = {
        name: value
        for name in ("definition", "pattern", "notes", "cefr_level", "register")
        if (value := _text(values.get(name))) is not None
    }
    limits = {"pronunciation_ipa": 255, "pronunciation_audio_url": 512}
    for name, _ in PRONUNCIATION_COLUMNS:
        if value := _text(values.get(name)):
            if len(value) > limits.get(name, 4000):
                raise InvalidWorkbookError(f"{name} is too long")
            fields[name] = value
    if "cefr_level" in fields:
        fields["cefr_level"] = fields["cefr_level"].upper()
    for name, allowed in (("cefr_level", CEFR_LEVELS), ("register", REGISTER_VALUES)):
        if name in fields and fields[name] not in allowed:
            raise InvalidWorkbookError(f"Invalid {name}: {fields[name]}")
    pos = _text(values.get("part_of_speech"))
    if pos:
        fields["part_of_speech"] = _validate_part_of_speech(
            POS_ALIASES.get(pos.lower(), pos.lower()), "Workbook", 0
        )
    if countability := _text(values.get("countability")):
        fields["countability"] = _validate_countability(countability, "Workbook", 0)
    if translations := _text(values.get("translations")):
        fields["translations"] = _ordered_unique(_split_translation_cell(translations))
        if not fields["translations"]:
            raise InvalidWorkbookError("Translations must contain at least one value or be blank")
    if examples := _text(values.get("examples")):
        fields["examples"] = _split_examples_cell(examples, source_language=language)
    knowledge = _integer(values.get("knowledge_level"), "Knowledge")
    if knowledge is not None and knowledge > 5:
        raise InvalidWorkbookError("Knowledge must be between 1 and 5")
    row = {"term": term, "word_id": _integer(values.get("word_id"), "Word ID"), "fields": fields}
    # Preserve the original text only when parsing changed its delimiters.
    for name, separator in ENTRY_SEPARATORS.items():
        if name in fields and separator.join(fields[name]) != (raw := _text(values[name])):
            row.setdefault("original_cells", {})[name] = raw
    return row


def _parse_topic(values: dict) -> dict:
    name = _text(values.get("topic"))
    if not name or len(name) > TOPIC_NAME_MAX_LEN:
        raise InvalidWorkbookError(f"Topic must contain 1 to {TOPIC_NAME_MAX_LEN} characters")
    return {
        "name": name,
        "id": _integer(values.get("topic id"), "Topic ID"),
        "parent_topic_id": _integer(values.get("parent id"), "Parent ID"),
        "description": _text(values.get("description")),
    }
