"""Regression checks for the shared preview, apply and recovery path."""

from io import BytesIO

import pytest
from openpyxl import Workbook
from sqlalchemy.orm import Session

from app.features.languages.catalog import configure_language
from app.features.topics.model import Topic
from app.features.words.model import Word, WordExample, WordTranslation
from app.features.words.workbook.flat import build_flat_workbook
from app.features.words.workbook.import_batches import (
    StaleImportError,
    apply_import,
    preview_import,
    recovery_record,
)
from app.features.words.workbook.import_models import WorkbookImportBatch
from app.features.words.workbook.import_source import read_import_source
from app.features.words.workbook.language import LANGUAGE_SHEET


def workbook(rows, *, extra=None, streaming=False):
    book = Workbook(write_only=streaming)
    sheet = book.create_sheet() if streaming else book.active
    sheet.title = "Words"
    for row in rows:
        sheet.append(row)
    for name, extra_rows in (extra or {}).items():
        sheet = book.create_sheet(name)
        for row in extra_rows:
            sheet.append(row)
    stream = BytesIO()
    book.save(stream)
    return stream.getvalue()


def preview(db, word):
    source = read_import_source(
        workbook(
            [
                ["Word ID", "Word", "Translations", "Definition", "Topic IDs"],
                [word.id, word.term, "привет", "planned edit", word.topics[0].id],
            ]
        )
    )
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert not result["errors"]
    return result["batch_id"], result["plan_hash"]


@pytest.fixture
def cached_library(concurrency_engine):
    with Session(concurrency_engine, expire_on_commit=False) as db:
        word = Word(
            term="hello",
            definition="old",
            topics=[Topic(name="Greetings", slug="greetings")],
            translation_items=[WordTranslation(language="ru", position=0, value="привет")],
        )
        db.add(word)
        db.commit()
        yield db, word


@pytest.mark.parametrize("field", ["definition", "translation", "topic"])
def test_apply_rechecks_cached_rows_and_relationships(cached_library, field):
    db, word = cached_library
    batch = preview(db, word)
    with Session(db.get_bind()) as other:
        current = other.get(Word, word.id)
        if field == "definition":
            current.definition = "newer edit"
        elif field == "translation":
            current.translation_items[0].value = "здравствуйте"
        else:
            current.topics[0].name = "Introductions"
        other.commit()
    with pytest.raises(StaleImportError):
        apply_import(db, *batch)
    db.rollback()
    assert word.definition == ("newer edit" if field == "definition" else "old")
    assert word.translation_items[0].value == (
        "здравствуйте" if field == "translation" else "привет"
    )


@pytest.mark.parametrize("operation", ["recover", "replay"])
def test_completed_receipt_overrides_cached_preview(cached_library, operation):
    db, word = cached_library
    batch_id, digest = preview(db, word)
    cached = db.get(WorkbookImportBatch, batch_id)
    db.commit()
    with Session(db.get_bind()) as other:
        result = apply_import(other, batch_id, digest)
    assert cached.result is None
    if operation == "recover":
        assert recovery_record(db, batch_id)["payload"]["plan_hash"] == digest
    else:
        assert apply_import(db, batch_id, digest) == {**result, "replayed": True}


def test_separator_only_translation_cannot_erase_existing_content(cached_library):
    db, word = cached_library
    source = read_import_source(
        workbook(
            [
                ["Word ID", "Word", "Translations", "Topic IDs"],
                [word.id, word.term, " ; ;\n;", word.topics[0].id],
            ]
        )
    )
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert result["errors"] and result["batch_id"] is None


@pytest.mark.parametrize(
    "language, example",
    [
        ("ru", "Я здесь."),
        ("ru", "RU: Я здесь.\nEN: I am here."),
        ("tt", "Мин монда."),
    ],
)
def test_cyrillic_examples_survive_flat_export(cached_library, language, example):
    db, word = cached_library
    configure_language(db, language, "en")
    word.language = word.topics[0].language = language
    word.example_items = [WordExample(position=0, value=example)]
    db.commit()
    source = read_import_source(build_flat_workbook(db))
    assert not source["errors"]
    assert source["rows"][0]["fields"]["examples"] == [example]
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert not result["errors"]
    assert result["summary"]["unchanged"] == 1


ROWS = [["Word", "Translation", "Topics"], ["hello", "привет", "Greetings"]]


@pytest.mark.parametrize(
    "extra",
    [
        {LANGUAGE_SHEET: []},
        {LANGUAGE_SHEET: [["language", "de", "x"], ["translation_language", "en", "y"]]},
        {LANGUAGE_SHEET: [["language", "de"], ["language", "en"], ["translation_language", "ru"]]},
        {"Topics": [["Topic", "Topic ID", "Topic ID"], ["Greetings", 2, 3]]},
        {"Additional": []},
        {"Additional": [["Word", "=1+1"]]},
        {"Additional": [["Word", "Ignored"], [None, "=1+1"]]},
    ],
)
def test_invalid_metadata_headers_and_formulas_are_reported(extra):
    assert read_import_source(workbook(ROWS, extra=extra))["errors"]


def test_streaming_workbook_without_dimensions_is_read():
    assert read_import_source(workbook(ROWS, streaming=True))["rows"][0]["term"] == "hello"


@pytest.mark.parametrize("reverse", [True, False])
def test_missing_part_of_speech_cannot_create_ambiguous_pair(cached_library, reverse):
    db, word = cached_library
    rows = [["Run", "бег", word.topics[0].id, None], ["run", "бегать", word.topics[0].id, "verb"]]
    source = read_import_source(
        workbook(
            [
                ["Word", "Translation", "Topic IDs", "POS"],
                *(reversed(rows) if reverse else rows),
            ]
        )
    )
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert any("ambiguous" in error["message"].lower() for error in result["errors"])
    assert result["batch_id"] is None


def test_export_does_not_split_literal_semicolons_or_multiline_examples(cached_library):
    db, word = cached_library
    word.translation_items[0].value = "привет; разговорное"
    word.example_items = [WordExample(position=0, value="Hello!\nHow are you?")]
    db.commit()
    source = read_import_source(build_flat_workbook(db))
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert not result["errors"]
    assert result["summary"]["unchanged"] == 1


def test_edited_semicolon_separated_translations_still_split(cached_library):
    db, word = cached_library
    source = read_import_source(
        workbook(
            [
                ["Word ID", "Word", "Translations", "Topic IDs"],
                [word.id, word.term, "привет; здравствуйте", word.topics[0].id],
            ]
        )
    )
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert not result["errors"]
    assert result["entries"][0]["after"]["translations"] == ["привет", "здравствуйте"]


def test_unknown_part_of_speech_in_catalog_cannot_silently_be_discarded(cached_library):
    db, word = cached_library
    source = read_import_source(
        workbook(
            [
                ["Word", "Translation", "Topic IDs", "POS"],
                ["run", "бежать", word.topics[0].id, "verb"],
            ]
        )
    )
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert result["batch_id"] is None
    assert "part of speech" in result["errors"][0]["message"].lower()


def test_unrepresentable_word_id_is_a_preview_error(cached_library):
    db, word = cached_library
    source = read_import_source(
        workbook(
            [
                ["Word", "Word ID", "Topic IDs"],
                [word.term, "999999999999999999999999", word.topics[0].id],
            ]
        )
    )
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert result["errors"] and result["batch_id"] is None


def test_legacy_sheets_use_selected_language_and_keep_orphan_checks():
    book = workbook([["Word", "Examples"], ["слово", "Это слово."]])
    assert read_import_source(book)["errors"]
    assert read_import_source(book, language="ru")["rows"][0]["fields"]["examples"] == [
        "Это слово."
    ]
    orphan = workbook([["Word", "Examples"], ["word", "RU: Это слово."]])
    assert read_import_source(orphan)["errors"]


def test_streaming_workbook_enforces_actual_row_and_column_limits(monkeypatch):
    from app.features.words.workbook import import_source
    from app.features.words.workbook.format import InvalidWorkbookError

    wide = workbook([ROWS[0], [*ROWS[1], *([None] * 47), "extra"]], streaming=True)
    assert "Too many columns" in read_import_source(wide)["errors"][0]["message"]
    monkeypatch.setattr(import_source, "MAX_IMPORT_ROWS", 2)
    with pytest.raises(InvalidWorkbookError, match="row limit"):
        read_import_source(workbook([*ROWS, ROWS[1]], streaming=True))


def test_damaged_worksheet_is_a_validation_error():
    from zipfile import ZipFile

    from app.features.words.workbook.format import InvalidWorkbookError

    damaged = BytesIO()
    with ZipFile(BytesIO(workbook(ROWS))) as source, ZipFile(damaged, "w") as target:
        for name in source.namelist():
            raw = source.read(name)
            if name == "xl/worksheets/sheet1.xml":
                raw = raw.removesuffix(b"</worksheet>")
            target.writestr(name, raw)
    with pytest.raises(InvalidWorkbookError, match="Failed to read XLSX"):
        read_import_source(damaged.getvalue())


def test_foreign_topic_links_are_hidden_and_block_unsafe_updates(cached_library):
    from app.features.words.schemas import WordResponse

    db, word = cached_library
    original = word.topics[0].id
    word.topics.append(Topic(name="Foreign", slug="foreign", language="de"))
    db.commit()
    assert WordResponse.from_word(word).topic_ids == [original]
    source = read_import_source(build_flat_workbook(db))
    assert source["rows"][0]["topic_refs"] == [f"id:{original}"]
    result = preview_import(db, source, mode="content", minimum_translations=0)
    assert result["batch_id"] is None
    assert "outside the selected language" in result["errors"][0]["message"]
