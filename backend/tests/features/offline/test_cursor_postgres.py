import os
import runpy
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.features.auth.service import create_session
from app.features.offline import cursor as cursor_service
from app.features.offline.cursor import CatalogChangeRequest
from app.features.offline.router import get_cursor_changes, get_snapshot, sync_change
from app.features.offline.service import OfflineChange, word_data
from app.features.stats.recall import RecallBatch
from app.features.stats.recall_model import RecallAttempt
from app.features.stats.router import post_recall_attempts
from app.features.topics.model import Topic
from app.features.words.model import PartsOfSpeech, Word, WordExample
from app.main import app
from app.shared.auth import build_csrf_token
from app.shared.config import settings
from app.shared.db import Base
from app.shared.deps import get_db

MIGRATION = Path(__file__).resolve().parents[3] / "alembic/versions/20261128_0018_offline_cursor.py"
CHECKPOINT_MIGRATION = MIGRATION.with_name("20261128_0020_offline_cursor_checkpoints.py")


def _migrate(engine, action, path=MIGRATION):
    migration = runpy.run_path(str(path))
    with engine.begin() as connection, Operations.context(MigrationContext.configure(connection)):
        migration[action]()


@pytest.fixture
def catalog_engine():
    port = os.environ.get("LEXORA_REVIEW_TEST_POSTGRES_PORT")
    if not port:
        pytest.skip("Disposable PostgreSQL port not supplied")
    assert port.isdecimal() and 1024 <= int(port) <= 65535
    url = f"postgresql+psycopg://lexora_review_test:local-test-only@127.0.0.1:{port}/lexora_review_test"
    schema = "offline_cursor_" + uuid4().hex
    root = create_engine(url)
    engine = create_engine(url, connect_args={"options": f"-csearch_path={schema}"})
    try:
        with root.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        Base.metadata.create_all(engine)
        _migrate(engine, "upgrade")
        _migrate(engine, "upgrade", CHECKPOINT_MIGRATION)
        yield engine
    finally:
        engine.dispose()
        with root.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        root.dispose()


def _snapshot(engine, version=1):
    with Session(engine) as db:
        return get_snapshot(db, all_languages=True, include_cursor=True, cursor_version=version)


def _changes(engine, cursor, **filters):
    with Session(engine) as db:
        return get_cursor_changes(CatalogChangeRequest.model_validate({"cursor": cursor, **filters}), db)


@pytest.mark.parametrize("version", [True, 1.0, "1", 3])
def test_cursor_requires_an_integer_protocol_version(version):
    with pytest.raises(ValidationError):
        CatalogChangeRequest.model_validate({"cursor": {"version": version, "epoch": "a" * 32, "revision": "0"}})


def test_cursor_does_not_skip_a_repeatable_read_writer_that_commits_later(catalog_engine):
    with Session(catalog_engine) as db, db.begin():
        first = Word(term="cursor first")
        second = Word(term="cursor second", language="es")
        db.add_all([first, second])
        db.flush()
        first_id, second_id = first.id, second.id
    initial = _snapshot(catalog_engine)["cursor"]

    def update_definition(connection, word_id, definition):
        connection.execute(text("SET LOCAL statement_timeout = 5000"))
        connection.execute(
            text("UPDATE words SET definition = :definition WHERE id = :word_id"),
            {"word_id": word_id, "definition": definition},
        )

    with catalog_engine.connect().execution_options(isolation_level="REPEATABLE READ") as older, older.begin():
        update_definition(older, first_id, "Written first, committed last")
        with catalog_engine.connect().execution_options(isolation_level="REPEATABLE READ") as newer, newer.begin():
            update_definition(newer, second_id, "Written last, committed first")
        between = _changes(catalog_engine, initial)
        assert [row["id"] for row in between["words"]] == [second_id]

    after = _changes(catalog_engine, between["cursor"])
    assert [row["id"] for row in after["words"]] == [first_id]
    assert int(initial["revision"]) < int(between["cursor"]["revision"]) < int(after["cursor"]["revision"])

    with catalog_engine.connect() as connection:
        rolled_back = connection.begin()
        update_definition(connection, first_id, "Discarded edit")
        connection.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
        rolled_back.rollback()
    unchanged = _changes(catalog_engine, after["cursor"])
    assert unchanged["cursor"] == after["cursor"]
    assert unchanged["words"] == []


def test_cursor_routes_include_related_rows_and_purges_and_fall_back_after_migration_rollback(
    catalog_engine, auth_db
):
    def catalog_db():
        with Session(catalog_engine) as db:
            yield db

    with Session(catalog_engine) as db, db.begin():
        topic = Topic(name="Cursor topic", slug="cursor-topic")
        pos = PartsOfSpeech(name="cursor adjective")
        word = Word(term="cursor patient", topics=[topic], part_of_speech=pos)
        db.add(word)
        db.flush()
        word_id, topic_id, pos_id = word.id, topic.id, pos.id

    token = create_session(auth_db)
    headers = {"X-CSRF-Token": build_csrf_token(settings.secret_key, token), "X-Lexora-All-Languages": "true"}
    app.dependency_overrides[get_db] = catalog_db
    try:
        client = TestClient(app)
        client.cookies.set("session", token)
        response = client.get("/api/offline/snapshot?include_cursor=true&include_revisions=true", headers=headers)
        assert response.status_code == 200
        baseline = response.json()
        assert "revisions" not in baseline
        assert baseline["words"][0]["id"] == word_id
        response = client.get(
            "/api/offline/snapshot?include_cursor=true&cursor_version=2", headers=headers,
        )
        assert response.status_code == 200
        checkpoint = response.json()["cursor"]
        assert checkpoint["version"] == 2
        response = client.post(
            "/api/offline/cursor?cursor_version=2", headers=headers, json={"cursor": baseline["cursor"]},
        )
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "offline_cursor_reseed"

        with Session(catalog_engine) as db, db.begin():
            db.add(WordExample(word_id=word_id, position=0, value="Please be patient."))
            db.get(PartsOfSpeech, pos_id).name = "renamed cursor adjective"

        response = client.post("/api/offline/cursor", headers=headers, json={"cursor": baseline["cursor"]})
        assert response.status_code == 200
        changed = response.json()
        assert [row["id"] for row in changed["words"]] == [word_id]
        assert changed["words"][0]["example_entries"] == ["Please be patient."]
        assert changed["words"][0]["part_of_speech"] == "renamed cursor adjective"
        assert changed["words"][0]["updated_at"] == baseline["words"][0]["updated_at"]
        assert changed["topics"] == []

        response = client.post("/api/offline/cursor", headers=headers, json={"cursor": checkpoint})
        assert response.status_code == 200
        assert response.json()["words"] == changed["words"]
        assert response.json()["has_more"] is False

        with Session(catalog_engine) as db, db.begin():
            db.delete(db.get(Word, word_id))
            db.flush()
            db.delete(db.get(Topic, topic_id))
            db.add(Word(term="catalog row survives migration rollback"))

        response = client.post("/api/offline/cursor", headers=headers, json={"cursor": changed["cursor"]})
        assert response.status_code == 200
        purged = response.json()
        assert purged["removed_word_ids"] == [word_id]
        assert purged["removed_topic_ids"] == [topic_id]

        _migrate(catalog_engine, "downgrade")
        response = client.post("/api/offline/cursor", headers=headers, json={"cursor": purged["cursor"]})
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "offline_cursor_reseed"

        response = client.get("/api/offline/snapshot?include_cursor=true&include_revisions=true", headers=headers)
        assert response.status_code == 200
        fallback = response.json()
        assert "cursor" not in fallback
        assert fallback["words"][0]["term"] == "catalog row survives migration rollback"
        response = client.post("/api/offline/delta", headers=headers, json=fallback["revisions"])
        assert response.status_code == 200
        assert response.json()["words"] == []
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_checkpoint_rejects_a_reused_revision_after_database_rewind(catalog_engine):
    with Session(catalog_engine) as db, db.begin():
        word = Word(term="checkpoint word", definition="Before")
        db.add(word)
        db.flush()
        word_id = word.id
    before = _snapshot(catalog_engine, version=2)["cursor"]

    with Session(catalog_engine) as db, db.begin():
        db.get(Word, word_id).definition = "First branch"
    old_tip = _snapshot(catalog_engine, version=2)["cursor"]

    # Rewind a transaction's data and journal together, as a point-in-time
    # recovery would do, then commit a different transaction at its revision.
    with catalog_engine.begin() as connection:
        connection.execute(text("SET LOCAL session_replication_role = replica"))
        connection.execute(text("UPDATE words SET definition = 'Before' WHERE id = :id"), {"id": word_id})
        connection.execute(text("DELETE FROM offline_catalog_changes WHERE revision > :base"), {"base": int(before["revision"])})
        connection.execute(text("SELECT setval('offline_catalog_revision_seq', :base)"), {"base": int(before["revision"])})
    with Session(catalog_engine) as db, db.begin():
        db.get(Word, word_id).definition = "Replacement branch"
    new_tip = _snapshot(catalog_engine, version=2)["cursor"]

    assert new_tip["epoch"] == old_tip["epoch"]
    assert new_tip["revision"] == old_tip["revision"]
    assert new_tip["checkpoint"] != old_tip["checkpoint"]
    with pytest.raises(HTTPException, match="Refresh the saved library"):
        _changes(catalog_engine, old_tip)
    assert _changes(catalog_engine, before)["words"][0]["definition"] == "Replacement branch"
    with Session(catalog_engine) as db:
        pending = OfflineChange(
            id=uuid4(), entity="word", action="update", entity_id=word_id,
            before=word_data(db.get(Word, word_id)), data={"knowledge_level": 4},
        )
        with pytest.raises(HTTPException) as rejected:
            sync_change(pending, db, catalog_epoch=old_tip["epoch"],
                        catalog_revision=old_tip["revision"], catalog_checkpoint=old_tip["checkpoint"])
        assert rejected.value.status_code == 409
        assert rejected.value.detail["code"] == "offline_catalog_mismatch"
        assert db.get(Word, word_id).knowledge_level != 4

        for incomplete in (
            {"catalog_revision": new_tip["revision"]},
            {"catalog_checkpoint": new_tip["checkpoint"]},
        ):
            with pytest.raises(HTTPException) as rejected:
                sync_change(pending, db, catalog_epoch=new_tip["epoch"], **incomplete)
            assert rejected.value.detail["code"] == "offline_catalog_mismatch"
        result = sync_change(pending, db, catalog_epoch=new_tip["epoch"],
                             catalog_revision=new_tip["revision"], catalog_checkpoint=new_tip["checkpoint"])
        assert result["entity_id"] == word_id
        assert db.get(Word, word_id).knowledge_level == 4


def test_checkpoint_delta_resumes_within_one_large_transaction(catalog_engine, monkeypatch):
    monkeypatch.setattr(cursor_service, "PAGED_CHANGE_ROWS", 2)
    baseline = _snapshot(catalog_engine, version=2)["cursor"]
    with Session(catalog_engine) as db, db.begin():
        db.add(Topic(name="paged topic", slug="paged-topic"))
        words = [Word(term=f"paged word {index}") for index in range(1, 5)]
        db.add_all(words)
        db.flush()
        ids = [word.id for word in words]
    tip = _snapshot(catalog_engine, version=2)["cursor"]

    first = _changes(catalog_engine, baseline, force_word_ids=[999])
    assert first["has_more"] is True
    assert len(first["topics"]) == 1
    assert [word["id"] for word in first["words"]] == ids[:1]
    assert first["removed_word_ids"] == [999]
    assert first["cursor"] == {**tip, "after": {"kind": "word", "id": ids[0]}}

    second = _changes(catalog_engine, first["cursor"])
    assert second["has_more"] is True
    assert [word["id"] for word in second["words"]] == ids[1:3]
    assert second["cursor"] == {**tip, "after": {"kind": "word", "id": ids[2]}}

    # Restart from the durable page while another transaction has been added.
    with Session(catalog_engine) as db, db.begin():
        db.delete(db.get(Word, ids[0]))
    final = _changes(catalog_engine, second["cursor"])
    assert final["has_more"] is False
    assert [word["id"] for word in final["words"]] == ids[3:]
    assert final["removed_word_ids"] == ids[:1]
    assert final["cursor"] == _snapshot(catalog_engine, version=2)["cursor"]


def test_checkpoint_cursor_catches_up_beyond_the_legacy_limit(catalog_engine):
    start = _snapshot(catalog_engine, version=2)["cursor"]
    legacy = _snapshot(catalog_engine)["cursor"]
    count = cursor_service.MAX_CHANGED_ROWS + 1
    with catalog_engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO words (term)
            SELECT 'cursor limit word ' || number FROM generate_series(1, :count) AS numbers(number)
        """), {"count": count})
    with pytest.raises(HTTPException, match="Refresh the saved library"):
        _changes(catalog_engine, legacy)

    cursor = start
    downloaded = set()
    for _ in range(count // cursor_service.PAGED_CHANGE_ROWS + 1):
        page = _changes(catalog_engine, cursor)
        word_ids = {word["id"] for word in page["words"]}
        assert word_ids
        assert downloaded.isdisjoint(word_ids)
        downloaded.update(word_ids)
        cursor = page["cursor"]
        if not page["has_more"]:
            break
    assert len(downloaded) == count
    assert not page["has_more"]
    assert cursor == _snapshot(catalog_engine, version=2)["cursor"]


def test_upgrading_existing_journal_seeds_a_checkpoint_and_legacy_clients_still_work(catalog_engine):
    _migrate(catalog_engine, "downgrade", CHECKPOINT_MIGRATION)
    with Session(catalog_engine) as db, db.begin():
        db.add(Word(term="Before cursor version two"))
    legacy = _snapshot(catalog_engine)["cursor"]
    assert _snapshot(catalog_engine, version=2)["cursor"] == legacy

    _migrate(catalog_engine, "upgrade", CHECKPOINT_MIGRATION)
    checkpoint = _snapshot(catalog_engine, version=2)["cursor"]
    assert checkpoint["version"] == 2
    assert checkpoint["epoch"] == legacy["epoch"]
    assert checkpoint["revision"] == legacy["revision"]
    assert len(checkpoint["checkpoint"]) == 32
    assert _changes(catalog_engine, checkpoint)["has_more"] is False
    assert "has_more" not in _changes(catalog_engine, legacy)


def test_partial_cursor_rejects_a_rewind_of_rows_read_ahead(catalog_engine, monkeypatch):
    monkeypatch.setattr(cursor_service, "PAGED_CHANGE_ROWS", 2)
    baseline = _snapshot(catalog_engine, version=2)["cursor"]
    with Session(catalog_engine) as db, db.begin():
        words = [Word(term=f"paging horizon {index}", definition="Before") for index in range(3)]
        db.add_all(words)
        db.flush()
        word_id = words[0].id
    before = _snapshot(catalog_engine, version=2)["cursor"]
    with Session(catalog_engine) as db, db.begin():
        db.get(Word, word_id).definition = "Read ahead"
    latest = _snapshot(catalog_engine, version=2)["cursor"]

    first = _changes(catalog_engine, baseline)
    assert first["has_more"] is True
    assert first["words"][0]["definition"] == "Read ahead"
    assert first["cursor"]["revision"] == before["revision"]
    assert first["cursor"]["read_through"] == {key: latest[key] for key in ("revision", "checkpoint")}

    with catalog_engine.begin() as connection:
        connection.execute(text("SET LOCAL session_replication_role = replica"))
        connection.execute(text("UPDATE words SET definition = 'Before' WHERE id = :id"), {"id": word_id})
        connection.execute(text("DELETE FROM offline_catalog_changes WHERE revision > :base"), {"base": int(before["revision"])})
    with pytest.raises(HTTPException, match="Refresh the saved library"):
        _changes(catalog_engine, first["cursor"])


@pytest.mark.parametrize("with_epoch", [False, True])
def test_legacy_mutation_matches_the_word_identity_before_applying(catalog_engine, with_epoch):
    with Session(catalog_engine) as db, db.begin():
        word = Word(term="Unrelated replacement word", knowledge_level=1)
        db.add(word)
        db.flush()
        word_id = word.id
    epoch = _snapshot(catalog_engine)["cursor"]["epoch"] if with_epoch else None
    with Session(catalog_engine) as db:
        real = word_data(db.get(Word, word_id))
        stale = {**real, "term": "Previously saved word", "created_at": "2025-01-01T12:00:00Z"}
        changes = {"entity": "word", "entity_id": word_id, "action": "update", "data": {"knowledge_level": 4}}
        with pytest.raises(HTTPException) as rejected:
            sync_change(OfflineChange(id=uuid4(), before=stale, **changes), db, catalog_epoch=epoch)
        assert rejected.value.status_code == 409
        assert db.get(Word, word_id).knowledge_level == 1
        result = sync_change(OfflineChange(id=uuid4(), before=real, **changes), db, catalog_epoch=epoch)
        assert result["entity_id"] == word_id
        assert db.get(Word, word_id).knowledge_level == 4


def test_recall_checks_original_branch_and_preserves_unverifiable_legacy_answers(catalog_engine):
    with Session(catalog_engine) as db, db.begin():
        word = Word(term="Original recall word")
        db.add(word)
        db.flush()
        word_id, original_creation = word.id, word.created_at
    before = _snapshot(catalog_engine, version=2)["cursor"]
    with Session(catalog_engine) as db, db.begin():
        db.get(Word, word_id).definition = "Old branch"
    old = _snapshot(catalog_engine, version=2)["cursor"]
    with catalog_engine.begin() as connection:
        connection.execute(text("DELETE FROM offline_catalog_changes WHERE revision > :base"), {"base": int(before["revision"])})
        connection.execute(text("SELECT setval('offline_catalog_revision_seq', :base)"), {"base": int(before["revision"])})
    with Session(catalog_engine) as db, db.begin():
        db.get(Word, word_id).created_at = original_creation + timedelta(seconds=1)
    latest = _snapshot(catalog_engine, version=2)["cursor"]
    assert old["revision"] == latest["revision"]
    assert old["epoch"] == latest["epoch"]
    assert old["checkpoint"] != latest["checkpoint"]

    queued = {"id": str(uuid4()), "word_id": word_id, "language": "en",
              "translation_language": "ru", "recalled": True, "occurred_at": datetime.now(UTC)}
    with Session(catalog_engine) as db:
        legacy = RecallBatch(attempts=[queued])
        held = post_recall_attempts(legacy, db, catalog_epoch=old["epoch"])
        assert held == {"accepted_ids": [], "discarded_ids": [], "unverified_ids": [queued["id"]]}
        assert db.get(RecallAttempt, queued["id"]) is None

        with pytest.raises(HTTPException) as error:
            post_recall_attempts(legacy, db, catalog_epoch=old["epoch"],
                                 catalog_revision=old["revision"], catalog_checkpoint=old["checkpoint"])
        assert error.value.detail["code"] == "offline_catalog_mismatch"
        db.rollback()

        wrong_word = RecallBatch(attempts=[{**queued, "word_created_at": original_creation}])
        assert post_recall_attempts(wrong_word, db)["unverified_ids"] == [queued["id"]]
        assert db.get(RecallAttempt, queued["id"]) is None

        right_word = RecallBatch(attempts=[{**queued, "word_created_at": original_creation + timedelta(seconds=1)}])
        assert post_recall_attempts(right_word, db, catalog_epoch=latest["epoch"],
                                    catalog_revision=latest["revision"], catalog_checkpoint=latest["checkpoint"])["accepted_ids"] == [queued["id"]]
        assert post_recall_attempts(legacy, db)["accepted_ids"] == [queued["id"]]
