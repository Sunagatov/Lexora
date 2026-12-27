from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from openpyxl import Workbook

from app.features.words.workbook import cells as workbook_cells
from app.features.words.workbook import format as workbook_format
from app.features.words.workbook import service as workbook_service


def test_normalize_countability_canonicalizes_known_values() -> None:
    assert workbook_cells._normalize_countability("countable") == "countable"
    assert workbook_cells._normalize_countability(" UnCountable ") == "uncountable"
    assert workbook_cells._normalize_countability("both") == "both"
    assert workbook_cells._normalize_countability("plural") == "plural"
    assert workbook_cells._normalize_countability("Collective") == "collective"
    assert workbook_cells._normalize_countability("") is None


def test_countability_validation_range_covers_all_export_values() -> None:
    workbook = Workbook()
    ws = workbook.active
    workbook_format._create_lists_sheet(workbook)
    workbook_format._add_validations(workbook, ws, 5)

    countability_values = [
        workbook[workbook_format.LISTS_SHEET_NAME].cell(row=row, column=2).value
        for row in range(1, len(workbook_format.COUNTABILITY_VALUES) + 1)
    ]
    assert countability_values == workbook_format.COUNTABILITY_VALUES

    countability_validation = next(
        dv for dv in ws.data_validations.dataValidation
        if str(dv.sqref) == "F2:F5"
    )
    assert countability_validation.formula1 == (
        f"={workbook_format.LISTS_SHEET_NAME}!$B$1:$B${len(workbook_format.COUNTABILITY_VALUES)}"
    )


def test_countability_values_are_lowercase() -> None:
    """Countability values in the workbook are now lowercase."""
    assert workbook_format.COUNTABILITY_VALUES == ["countable", "uncountable", "both", "plural", "collective"]


def test_load_export_words_by_topic_groups_shared_words_for_each_active_topic() -> None:
    db = MagicMock()
    shared_word = SimpleNamespace(id=10, term="alpha")
    topic_b_only_word = SimpleNamespace(id=11, term="beta")
    db.scalars.return_value.all.return_value = [shared_word, topic_b_only_word]
    db.execute.return_value.all.return_value = [
        (1, 10),
        (2, 10),
        (2, 11),
        (3, 10),
    ]

    result = workbook_service._load_export_words_by_topic(db, [1, 2])

    assert [word.id for word in result[1]] == [10]
    assert [word.id for word in result[2]] == [10, 11]


def test_meta_sheet_preserves_full_topic_name_when_sheet_title_is_truncated() -> None:
    full_topic_name = "Public Transport City Navigation Long Original Name"
    sheet_title = workbook_format._safe_sheet_title(full_topic_name, set())
    workbook = Workbook()

    workbook_format._create_meta_sheet(workbook, [(sheet_title, 28, full_topic_name)])

    meta = workbook[workbook_format.META_SHEET_NAME]
    assert len(sheet_title) == 31
    assert sheet_title != full_topic_name
    assert meta.cell(row=2, column=1).value == sheet_title
    assert meta.cell(row=2, column=3).value == full_topic_name


def test_safe_sheet_title_deduplicates_titles_with_suffix() -> None:
    used_titles: set[str] = set()

    first = workbook_format._safe_sheet_title("Travel / Phrases", used_titles)
    second = workbook_format._safe_sheet_title("Travel / Phrases", used_titles)

    assert first == "Travel Phrases"
    assert second == "Travel Phrases (2)"


def test_safe_sheet_title_falls_back_when_name_becomes_empty() -> None:
    sheet_title = workbook_format._safe_sheet_title("[]/*?:", set())

    assert sheet_title == "Topic"


def test_validate_countability_rejects_unknown_value() -> None:
    with pytest.raises(workbook_format.InvalidWorkbookError) as exc_info:
        workbook_cells._validate_countability("sometimes", "Sheet", 7)

    assert "countability must be blank or one of" in str(exc_info.value)


def test_validate_part_of_speech_rejects_unknown_value() -> None:
    with pytest.raises(workbook_format.InvalidWorkbookError) as exc_info:
        workbook_cells._validate_part_of_speech("article", "Sheet", 7)

    assert "part of speech must be blank or one of" in str(exc_info.value)


def test_validate_max_length_rejects_too_long_value() -> None:
    with pytest.raises(workbook_format.InvalidWorkbookError) as exc_info:
        workbook_cells._validate_max_length("abcd", 3, "word", "Sheet", 4)

    assert "word must be at most 3 characters" in str(exc_info.value)


def test_import_rejects_oversized_workbook() -> None:
    content = b"0" * (workbook_format.MAX_WORKBOOK_BYTES + 1)

    with pytest.raises(workbook_format.InvalidWorkbookError) as exc_info:
        workbook_service.import_words_workbook(SimpleNamespace(), content)

    assert "Workbook is too large" in str(exc_info.value)
