from io import BytesIO

import pytest
from fastapi import HTTPException
from openpyxl import load_workbook
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.features.topics.model import Topic
from app.features.trash.service import restore_word_from_trash
from app.features.words.bulk.service import bulk_import
from app.features.words.model import (
    PartsOfSpeech,
    Word,
    WordAntonym,
    WordConfusable,
    WordSynonym,
    WordTranslation,
)
from app.features.words.repository import create_word, soft_delete_word, update_word
from app.features.words.schemas import BatchUpdateRequest, WordBulkCreate, WordCreate, WordUpdate
from app.features.words.workbook.flat import build_flat_workbook
from app.features.words.workbook.import_batches import apply_import, preview_import
from app.features.words.workbook.import_source import read_import_source
from app.features.words.workbook.service import build_words_workbook
from app.shared.db import Base


@pytest.fixture
def db():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


@pytest.mark.parametrize("unclassified", [True, False])
def test_restore_legal_same_spelling_different_pos(db, unclassified):
    topic = Topic(name="Inbox", slug="inbox")
    db.add_all([topic, PartsOfSpeech(name="noun"), PartsOfSpeech(name="verb")])
    db.commit()
    first = create_word(
        db,
        WordCreate(
            topic_ids=[topic.id], term="run", part_of_speech=None if unclassified else "verb"
        ),
    )
    create_word(db, WordCreate(topic_ids=[topic.id], term="run", part_of_speech="noun"))
    soft_delete_word(db, first)
    restored = restore_word_from_trash(db, first.id)
    assert restored.deleted_at is None


@pytest.mark.parametrize("translation_language", ["ru", "en"])
def test_export_edit_and_reimport_existing_word_without_selected_translation(
    db, translation_language
):
    topic = Topic(name="Inbox", slug="inbox")
    word = Word(
        term="run",
        topics=[topic],
        translation_items=[WordTranslation(position=0, language="ru", value="бежать")],
    )
    db.add(word)
    db.commit()
    db.info["translation_language"] = translation_language
    book = load_workbook(BytesIO(build_flat_workbook(db)))
    headers = {cell.value: cell.column for cell in book["Words"][1]}
    notes_header = next(name for name in headers if "note" in name.lower())
    book["Words"].cell(2, headers[notes_header], "Edited notes")
    content = BytesIO()
    book.save(content)
    source = read_import_source(content.getvalue())
    preview = preview_import(db, source, mode="content", minimum_translations=0)
    assert not preview["errors"], preview["errors"]
    result = apply_import(db, preview["batch_id"], preview["plan_hash"])
    assert result["updated"] == 1


@pytest.mark.parametrize("layout", ["flat", "topics"])
def test_export_keeps_equal_sign_vocabulary_as_literal_text(db, layout):
    topic = Topic(name="Math", slug="math")
    word = Word(
        term="=SUM(1,2)",
        topics=[topic],
        translation_items=[WordTranslation(position=0, language="ru", value="сумма")],
    )
    db.add(word)
    db.commit()
    content = build_flat_workbook(db) if layout == "flat" else build_words_workbook(db)[1]
    book = load_workbook(BytesIO(content))
    sheet = book["Words" if layout == "flat" else "Math"]
    assert sheet.cell(2, 2).value == "=SUM(1,2)"
    assert sheet.cell(2, 2).data_type == "s", (
        "Vocabulary content must never become an Excel formula"
    )
    source = read_import_source(content)
    assert not source["errors"], source["errors"]


def test_linked_entries_survive_reordering_and_translation_edits(db):
    topic = Topic(name="Inbox", slug="inbox")
    target = Word(term="high", topics=[topic])
    db.add(target)
    db.flush()
    word = Word(
        term="tall",
        topics=[topic],
        translation_items=[
            WordTranslation(position=0, language="en", value="of great height"),
            WordTranslation(position=0, language="ru", value="высокий"),
        ],
        synonym_items=[WordSynonym(position=0, value="high", target_word_id=target.id)],
        antonym_items=[WordAntonym(position=0, value="short")],
        confusable_items=[WordConfusable(position=0, value="high", target_word_id=target.id)],
    )
    db.add(word)
    db.commit()
    old_antonym = word.antonym_items[0]
    update_word(
        db,
        word,
        WordUpdate(
            translation_entries=["высокий", "рослый"],
            synonym_entries=["lofty", "High", " HIGH "],
            antonym_entries=["short"],
            confusable_entries=[{"value": "high", "explanation": "Compare height."}],
        ),
    )
    assert [(item.value, item.target_word_id) for item in word.synonym_items] == [
        ("lofty", None),
        ("High", target.id),
    ]
    assert word.antonym_items[0] is old_antonym
    assert word.confusable_items[0].target_word_id == target.id
    assert word.confusable_items[0].explanation == "Compare height."
    assert {(item.language, item.value) for item in word.translation_items} == {
        ("en", "of great height"),
        ("ru", "высокий"),
        ("ru", "рослый"),
    }
    update_word(db, word, WordUpdate(translation_entries=None, synonym_entries=[]))
    assert [(item.language, item.value) for item in word.translation_items] == [
        ("en", "of great height")
    ]
    assert not word.synonym_items


def test_bulk_import_checks_unclassified_duplicates_against_earlier_classified_words(db):
    db.add_all(
        [Topic(name="Inbox", slug="inbox"), PartsOfSpeech(name="noun"), PartsOfSpeech(name="verb")]
    )
    db.commit()
    payload = WordBulkCreate(
        topic_name="Inbox",
        words=[
            {"term": "other"},
            {"term": "run", "part_of_speech": "verb"},
            {"term": "RUN"},
            {"term": "run", "part_of_speech": "noun"},
        ],
    )
    result = bulk_import(db, payload)
    assert result.added_terms == ["other", "run", "run"]
    assert result.skipped_terms == ["RUN"]


@pytest.mark.parametrize(
    "patch",
    [
        {"pronunciation_ipa": "i" * 256},
        {"image_url": "a" * 513},
        {"pronunciation_audio_url": "a" * 513},
        {"verb_form": {"past_simple": "a" * 256}},
        {"confusable_entries": [{"value": "here"}, {"value": " HERE "}]},
    ],
)
def test_bad_word_fields_fail_before_the_database(patch):
    with pytest.raises(ValidationError):
        WordCreate(topic_ids=[1], term="hear", **patch)
    with pytest.raises(ValidationError):
        WordUpdate(**patch)


@pytest.mark.parametrize(
    "changes", [{}, {"add_topic_ids": [2], "remove_topic_ids": [2]}, {"remove_topic_ids": [0]}]
)
def test_batch_update_rejects_empty_or_contradictory_actions(changes):
    with pytest.raises(ValidationError):
        BatchUpdateRequest(word_ids=[1], **changes)


def test_invalid_part_of_speech_cannot_silently_clear_an_existing_classification(db):
    word = Word(
        term="run",
        topics=[Topic(name="Inbox", slug="inbox")],
        part_of_speech=PartsOfSpeech(name="verb"),
    )
    db.add(word)
    db.commit()
    with pytest.raises(HTTPException) as error:
        update_word(db, word, WordUpdate(part_of_speech="vrbe"))
    assert error.value.status_code == 422
    assert word.part_of_speech.name == "verb"
