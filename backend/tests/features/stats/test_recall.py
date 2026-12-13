from datetime import UTC, datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, event, null
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.features.auth.service import create_session
from app.features.languages.catalog import configure_language
from app.features.smart_review.model import StudyQueue, StudyQueueItem
from app.features.stats import recall
from app.features.stats.recall import RecallBatch
from app.features.stats.recall_model import RecallAttempt
from app.features.stats.router import get_recall_attempts, get_recall_due, post_recall_attempts
from app.features.words.constants import PROGRESS_SOURCE_SMART_REVIEW
from app.features.words.model import Word, WordTranslation
from app.features.words.progress import record_level_change
from app.main import app
from app.shared.auth import build_csrf_token
from app.shared.config import settings
from app.shared.db import Base
from app.shared.deps import get_db


@pytest.fixture
def db():
    engine = create_engine(
        "sqlite+pysqlite:///:memory:", poolclass=StaticPool, connect_args={"check_same_thread": False},
    )
    event.listen(engine, "connect", lambda connection, _: connection.execute("PRAGMA foreign_keys=ON"))
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


def translated_word(term, *, targets=("ru",), **fields):
    return Word(term=term, translation_items=[
        WordTranslation(position=0, language=target, value=f"{target} answer") for target in targets
    ], **fields)


def attempt(word, occurred_at, *, recalled, target="ru"):
    return {
        "id": str(uuid4()),
        "word_id": word.id,
        "language": word.language,
        "translation_language": target,
        "occurred_at": occurred_at,
        "recalled": recalled,
    }


def submit(db, *attempts):
    return post_recall_attempts(RecallBatch.model_validate({"attempts": attempts}), db)


def test_offline_practice_snapshot_is_private_and_includes_all_scopes(db, auth_db):
    now = datetime.now(UTC)
    first = translated_word("word", targets=("ru", "en"))
    second = translated_word("Wort", language="de")
    db.add_all([first, second])
    db.commit()
    first_id, second_id = first.id, second.id
    english_recall = attempt(first, now - timedelta(days=2), recalled=True, target="en")
    german_recall = attempt(second, now - timedelta(days=1), recalled=False)
    submit(db, english_recall, german_recall)
    queue = StudyQueue(expires_at=now, total_count=3, completed_count=3, is_active=False)
    db.add(queue)
    db.flush()
    db.add_all([
        StudyQueueItem(queue_id=queue.id, word_id=first_id, position=0, is_completed=True, completed_at=now - timedelta(days=2)),
        StudyQueueItem(queue_id=queue.id, word_id=first_id, position=1, is_completed=True, completed_at=now - timedelta(days=1)),
        StudyQueueItem(queue_id=queue.id, word_id=second_id, position=2, is_completed=True, completed_at=now - timedelta(days=366)),
    ])
    record_level_change(db, second_id, 1, 3, PROGRESS_SOURCE_SMART_REVIEW, occurred_at=now - timedelta(hours=1))
    db.commit()

    def recall_db():
        with Session(db.get_bind()) as session:
            yield session

    token = create_session(auth_db)
    endpoint = "/api/stats/learning/offline-practice"
    app.dependency_overrides[get_db] = recall_db
    try:
        with TestClient(app) as client:
            assert client.get(endpoint).status_code == 401
            client.cookies.set("session", token)
            assert client.get(endpoint).status_code == 403
            response = client.get(endpoint, headers={
                "X-CSRF-Token": build_csrf_token(settings.secret_key, token),
                "X-Lexora-Language": "en",
                "X-Lexora-Translation-Language": "ru",
            })
        assert response.status_code == 200
        result = response.json()
        assert result["epoch"] is None
        assert [item["id"] for item in result["attempts"]] == [english_recall["id"], german_recall["id"]]
        assert result["mix_reviewed_at"] == {
            str(first_id): (now - timedelta(days=1)).isoformat(),
            str(second_id): (now - timedelta(hours=1)).isoformat(),
        }
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_recall_post_checks_catalog_header_before_writing(db, auth_db):
    word = translated_word("rail")
    db.add(word)
    db.commit()
    entry = attempt(word, datetime.now(UTC), recalled=True)
    batch = RecallBatch.model_validate({"attempts": [entry]}).model_dump(mode="json")
    db.rollback()

    def recall_db():
        with Session(db.get_bind()) as session:
            yield session

    token = create_session(auth_db)
    headers = {"X-CSRF-Token": build_csrf_token(settings.secret_key, token)}
    endpoint = "/api/stats/learning/recall"
    app.dependency_overrides[get_db] = recall_db
    try:
        with TestClient(app) as client:
            client.cookies.set("session", token)
            rejected = client.post(endpoint, json=batch, headers={**headers, "X-Lexora-Catalog-Epoch": uuid4().hex})
            assert rejected.status_code == 409
            assert rejected.json()["detail"]["code"] == "offline_catalog_mismatch"
            assert db.get(RecallAttempt, entry["id"]) is None
            db.rollback()

            allowed = client.post(endpoint, json=batch, headers=headers)
            assert allowed.status_code == 200
            assert allowed.json() == {"accepted_ids": [entry["id"]], "discarded_ids": []}
            assert db.get(RecallAttempt, entry["id"]) is not None
    finally:
        del app.dependency_overrides[get_db]


def test_recall_replays_preserve_a_single_attempt_with_the_original_utc_time(db):
    word = translated_word("rail", knowledge_level=3)
    db.add(word)
    db.commit()
    occurred_at = datetime(2026, 1, 13, 20, 32, 10, tzinfo=UTC)
    entry = attempt(word, occurred_at, recalled=True)
    offset = timezone(timedelta(hours=3))
    same_entry = {**entry, "occurred_at": occurred_at.astimezone(offset).isoformat()}
    expected = {"accepted_ids": [entry["id"]], "discarded_ids": []}

    assert submit(db, entry, same_entry) == expected
    assert submit(db, same_entry) == expected
    assert get_recall_attempts(db) == {"attempts": [entry]}
    assert word.knowledge_level == 3


def test_conflicting_recall_id_does_not_commit_unrelated_attempts_in_the_batch(db):
    word = translated_word("rail")
    db.add(word)
    db.commit()
    now = datetime.now(UTC)
    first = attempt(word, now, recalled=True)
    second = attempt(word, now - timedelta(days=1), recalled=False)
    submit(db, first)

    with pytest.raises(HTTPException) as conflict:
        submit(db, second, {**first, "recalled": False})
    assert conflict.value.status_code == 409
    assert get_recall_attempts(db) == {"attempts": [first]}
    assert submit(db, second)["accepted_ids"] == [second["id"]]
    assert get_recall_attempts(db) == {"attempts": [second, first]}


def test_far_future_recall_is_rejected_without_hiding_a_word_or_partially_saving_the_batch(db):
    word = translated_word("rail", knowledge_level=1)
    db.add(word)
    db.commit()
    now = datetime.now(UTC)
    ordinary = attempt(word, now - timedelta(hours=1), recalled=True)
    future = attempt(word, now + timedelta(days=10), recalled=True)

    with pytest.raises(HTTPException) as rejected:
        submit(db, ordinary, future)
    assert rejected.value.status_code == 422
    assert rejected.value.detail["code"] == "recall_timestamp_ahead"
    assert get_recall_attempts(db) == {"attempts": []}
    assert [due.term for due in get_recall_due(db)] == ["rail"]


def test_slight_skew_preserves_exact_replay_and_only_schedules_after_the_time_arrives(db, monkeypatch):
    word = translated_word("rail", knowledge_level=1)
    db.add(word)
    db.commit()
    server_time = datetime(2026, 1, 6, 4, tzinfo=UTC)

    class ServerClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return server_time.astimezone(tz)

    monkeypatch.setattr(recall, "datetime", ServerClock)
    entry = attempt(word, server_time + timedelta(minutes=2), recalled=True)
    acknowledged = {"accepted_ids": [entry["id"]], "discarded_ids": []}

    assert submit(db, entry) == acknowledged
    assert get_recall_attempts(db) == {"attempts": [entry]}
    assert [due.term for due in get_recall_due(db)] == ["rail"]

    server_time += timedelta(minutes=3)
    assert submit(db, entry) == acknowledged
    assert get_recall_attempts(db) == {"attempts": [entry]}
    assert get_recall_due(db) == []


def test_legacy_future_recall_does_not_block_new_or_overdue_words_and_replay_still_works(db):
    now = datetime.now(UTC)
    new_word = translated_word("new despite a future attempt", knowledge_level=1)
    due_word = translated_word("overdue despite a future attempt", knowledge_level=4)
    db.add_all([new_word, due_word])
    db.commit()
    valid = attempt(due_word, now - timedelta(days=2), recalled=True)
    future = attempt(new_word, now + timedelta(days=40), recalled=True)
    later = attempt(due_word, now + timedelta(days=50), recalled=False)
    db.add_all([
        RecallAttempt(**valid),
        RecallAttempt(**future),
        RecallAttempt(**later),
    ])
    db.commit()

    assert submit(db, future) == {"accepted_ids": [future["id"]], "discarded_ids": []}
    assert get_recall_attempts(db) == {"attempts": [valid, future, later]}
    assert [word.term for word in get_recall_due(db)] == [
        "overdue despite a future attempt", "new despite a future attempt",
    ]


def test_due_practice_uses_chronological_history_then_weak_and_unrated_words(db):
    now = datetime.now(UTC)
    overdue = translated_word("overdue", knowledge_level=4)
    reset_by_late_miss = translated_word("reset by late miss", knowledge_level=4)
    parked = translated_word("parked", knowledge_level=5)
    archived = translated_word("archived", knowledge_level=1, deleted_at=now)
    fresh = [
        translated_word(f"new {index:02}", knowledge_level=null() if index == 0 else 1)
        for index in range(12)
    ]
    db.add_all([
        overdue, reset_by_late_miss, parked, archived, *fresh,
        translated_word("no Russian answer", targets=("en",), knowledge_level=1),
    ])
    db.commit()
    submit(
        db,
        attempt(reset_by_late_miss, now - timedelta(days=2), recalled=True),
        attempt(reset_by_late_miss, now - timedelta(days=4), recalled=True),
        attempt(overdue, now - timedelta(days=7), recalled=False),
        attempt(parked, now - timedelta(days=7), recalled=False),
        attempt(archived, now - timedelta(days=7), recalled=False),
    )
    assert [word.term for word in get_recall_due(db)] == [
        "overdue", *(f"new {index:02}" for index in range(9)),
    ]

    submit(db, attempt(reset_by_late_miss, now - timedelta(days=3), recalled=False))
    assert [word.term for word in get_recall_due(db)] == [
        "overdue", "reset by late miss", *(f"new {index:02}" for index in range(8)),
    ]


def test_recall_scopes_history_and_due_words_and_acknowledges_purged_ids(db):
    english = translated_word("rail", targets=("en", "ru"), knowledge_level=4)
    spanish = translated_word("tren", language="es", knowledge_level=4)
    db.add_all([english, spanish])
    db.commit()
    now = datetime.now(UTC)
    old_russian = attempt(english, now - timedelta(days=2), recalled=True)
    recent_english = attempt(english, now - timedelta(hours=1), recalled=True, target="en")
    spanish_recall = attempt(spanish, now - timedelta(days=2), recalled=False)

    assert submit(db, old_russian, recent_english, spanish_recall)["accepted_ids"] == [
        entry["id"] for entry in (old_russian, recent_english, spanish_recall)
    ]
    assert get_recall_attempts(db) == {"attempts": [old_russian]}
    assert [word.term for word in get_recall_due(db)] == ["rail"]

    configure_language(db, "en", "en")
    assert get_recall_attempts(db) == {"attempts": [recent_english]}
    assert get_recall_due(db) == []
    configure_language(db, "es", "ru")
    assert get_recall_attempts(db) == {"attempts": [spanish_recall]}
    assert [word.term for word in get_recall_due(db)] == ["tren"]

    db.execute(delete(Word).where(Word.id == spanish.id))
    db.commit()
    assert submit(db, spanish_recall) == {"accepted_ids": [], "discarded_ids": [spanish_recall["id"]]}
    assert get_recall_attempts(db) == {"attempts": []}


def test_due_misses_precede_older_due_successes_without_changing_ratings(db):
    now = datetime.now(UTC)
    success = translated_word("older success", knowledge_level=4)
    missed = translated_word("missed yesterday", knowledge_level=3)
    db.add_all([success, missed])
    db.commit()
    submit(db, attempt(success, now - timedelta(days=30), recalled=True),
           attempt(missed, now - timedelta(hours=25), recalled=False))
    assert [(word.term, word.knowledge_level) for word in get_recall_due(db)] == [
        ("missed yesterday", 3), ("older success", 4),
    ]
