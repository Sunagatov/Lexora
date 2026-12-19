from datetime import datetime

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.features.smart_review import model as review_model  # noqa: F401 - register relationships
from app.features.topics.model import Topic
from app.features.words.ai_curation.common import AiCurationImportError
from app.features.words.ai_curation.import_service import import_ai_curation
from app.features.words.ai_curation.schemas import AiCurationImportRequest
from app.features.words.ai_curation.service import (
    export_topic_words_lean_page,
    export_topic_words_page,
)
from app.features.words.ai_review.schemas import AiReviewImportRequest
from app.features.words.ai_review.service import AiReviewImportError, import_topic_ai_review
from app.features.words.model import PartsOfSpeech, Word, WordSynonym
from app.features.words.repository import update_word
from app.features.words.schemas import WordUpdate
from app.shared.db import Base


@pytest.fixture
def db():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


@pytest.mark.parametrize("update_content", [False, True])
def test_curation_update_and_reassign_do_not_mark_their_own_write_stale(db, update_content):
    source = Topic(name="Source", slug="source")
    target = Topic(name="Target", slug="target")
    word = Word(
        term="hello", topics=[source], definition="old definition", updated_at=datetime(2020, 1, 1)
    )
    db.add_all([word, target])
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=source.id,
        exported_at=datetime(2021, 1, 1),
        word_updates=[{"id": word.id, "definition": "new definition"}] if update_content else [],
        word_reassigns=[
            {
                "id": word.id,
                "add_topic_refs": [{"topic_id": target.id}],
                "remove_topic_ids": [source.id],
            }
        ],
    )
    result = import_ai_curation(db, payload)
    assert result.reassigned_words == 1
    assert {topic.id for topic in word.topics} == {target.id}


@pytest.mark.parametrize("changed_field", ["definition", "example_entries"])
def test_curation_detects_intervening_editor_changes(db, changed_field):
    source = Topic(name="Source", slug="source")
    word = Word(
        term="hello", topics=[source], definition="original", updated_at=datetime(2020, 1, 1)
    )
    db.add(word)
    db.commit()
    exported_at = datetime(2021, 1, 1)
    patch = (
        {"definition": "new manual definition"}
        if changed_field == "definition"
        else {"example_entries": ["A new example written manually after export."]}
    )
    update_word(db, word, WordUpdate(**patch))
    payload = AiCurationImportRequest(
        source_topic_id=source.id,
        exported_at=exported_at,
        word_updates=[{"id": word.id, "example_entries": ["An older AI example from the export."]}],
    )
    with pytest.raises(AiCurationImportError, match="modified after export"):
        import_ai_curation(db, payload)


def test_legacy_and_current_updates_share_a_limit():
    legacy = [{"op": "update_existing_word", "id": 501, "notes": "extra"}]
    updates = [{"id": i, "notes": "new"} for i in range(1, 501)]
    with pytest.raises(ValidationError, match="word_updates"):
        AiCurationImportRequest(source_topic_id=1, word_updates=updates, word_operations=legacy)
    assert len(updates) == 500
    assert legacy[0]["op"] == "update_existing_word"


@pytest.mark.parametrize(
    "field, operation",
    [
        (
            "word_creates",
            {
                "target_topic_refs": [{"topic_id": 1}],
                "term": "word",
                "translation_entries": ["слово"],
                "language": None,
            },
        ),
        ("word_updates", {"id": 1, "term": "   "}),
        ("word_reassigns", {"id": 1, "remove_topic_ids": [-1]}),
        ("word_reassigns", {"id": 1, "add_topic_refs": [{"topic_id": 2}], "remove_topic_ids": [2]}),
    ],
)
def test_invalid_operations_fail_request_validation(field, operation):
    with pytest.raises(ValidationError):
        AiCurationImportRequest(source_topic_id=1, **{field: [operation]})


def test_no_change_does_not_write_or_start_another_transaction(db):
    word = Word(term="hello", topics=[Topic(name="Source", slug="source")])
    db.add(word)
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=word.topics[0].id,
        word_updates=[{"id": word.id, "term": word.term, "example_entries": None}],
    )
    result = import_ai_curation(db, payload)
    assert (result.unchanged, result.updated_words) == (1, 0)
    assert not db.in_transaction()


def test_stale_identity_map_does_not_overwrite_an_intervening_change(db):
    word = Word(
        term="hello",
        topics=[Topic(name="Source", slug="source")],
        definition="old",
        updated_at=datetime(2020, 1, 1),
    )
    db.add(word)
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=word.topics[0].id,
        exported_at=datetime(2021, 1, 1),
        word_updates=[{"id": word.id, "definition": "stale edit"}],
    )
    with Session(db.get_bind()) as editor:
        update_word(editor, editor.get(Word, word.id), WordUpdate(definition="manual edit"))
    assert word.definition == "old"
    with pytest.raises(AiCurationImportError, match="modified after export"):
        import_ai_curation(db, payload)
    assert word.definition == "manual edit"


def test_curation_preserves_links_when_only_notes_change(db):
    topic = Topic(name="Source", slug="source")
    target = Word(term="hi", topics=[topic])
    db.add(target)
    db.flush()
    word = Word(
        term="hello",
        topics=[topic],
        synonym_items=[WordSynonym(position=0, value="hi", target_word_id=target.id)],
    )
    db.add(word)
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=topic.id,
        word_updates=[
            {"id": word.id, "term": "hello", "notes": "greeting", "synonym_entries": ["hi"]}
        ],
    )
    result = import_ai_curation(db, payload)
    assert result.updated_words == 1
    assert word.notes == "greeting"
    assert word.synonym_items[0].target_word_id == target.id


def test_curation_scopes_imports_and_both_exports_to_the_learning_language(db):
    topic = Topic(name="Source", slug="source")
    foreign = Word(term="salut", language="fr", topics=[topic])
    db.add(foreign)
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=topic.id,
        word_updates=[{"id": foreign.id, "definition": "changed"}],
    )
    full = export_topic_words_page(db, topic.id, 1, 10)
    lean = export_topic_words_lean_page(db, topic.id, 1, 10)
    assert full.pagination.total_items == lean.total_words == 0
    assert full.words == lean.words == []
    with pytest.raises(AiCurationImportError, match="do not exist"):
        import_ai_curation(db, payload)
    assert not db.in_transaction()


def test_curation_ipa_round_trip_and_implicit_library_language(db):
    db.info["language"] = "fr"
    topic = Topic(name="Source", slug="source", language="fr")
    db.add(topic)
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=topic.id,
        word_creates=[
            {
                "term": "salut",
                "target_topic_refs": [{"topic_id": topic.id}],
                "translation_entries": ["привет"],
                "pronunciation_ipa": "/sa.ly/",
            }
        ],
    )
    result = import_ai_curation(db, payload)
    assert not db.in_transaction()
    word = export_topic_words_page(db, topic.id, 1, 10).words[0]
    assert word.id == result.created_word_ids[0]
    assert (word.language, word.knowledge_level, word.pronunciation_ipa) == ("fr", 1, "/sa.ly/")


@pytest.mark.parametrize("dry_run", [True, False])
def test_ai_review_checks_duplicate_identity_and_rolls_back_earlier_changes(db, dry_run):
    topic = Topic(name="Inbox", slug="inbox")
    verb = Word(term="run", topics=[topic], part_of_speech=PartsOfSpeech(name="verb"))
    noun = Word(term="run", topics=[topic], part_of_speech=PartsOfSpeech(name="noun"))
    db.add_all([verb, noun])
    db.commit()
    payload = AiReviewImportRequest(
        topic_id=topic.id,
        dry_run=dry_run,
        words=[
            {"id": noun.id, "term": "run", "notes": "should roll back"},
            {"id": verb.id, "term": "run", "part_of_speech": "noun"},
        ],
    )
    with pytest.raises(AiReviewImportError):
        import_topic_ai_review(db, payload)
    assert not db.in_transaction()
    assert noun.notes is None
    assert verb.part_of_speech.name == "verb"


@pytest.mark.parametrize(
    "operation", [{"name": "Inbox"}, {"name": "Child", "parent_topic_id": 999}]
)
def test_curation_topic_conflicts_are_handled_as_import_errors(db, operation):
    topic = Topic(name="Inbox", slug="inbox")
    db.add(topic)
    db.commit()
    payload = AiCurationImportRequest(
        source_topic_id=topic.id, topic_operations=[{"client_key": "new", **operation}]
    )
    with pytest.raises(AiCurationImportError):
        import_ai_curation(db, payload)
    assert not db.in_transaction()
