from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.features.auth.service import create_session
from app.features.offline import router as offline_router
from app.features.offline.model import OfflineReceipt
from app.features.offline.router import (
    OfflineChangeBatch,
    get_catalog_identity,
    sync_change,
    sync_change_batch,
)
from app.features.offline.service import OfflineChange, word_data
from app.features.topics.model import Topic
from app.features.words.model import Word
from app.main import app
from app.shared.auth import build_csrf_token
from app.shared.config import settings
from app.shared.db import Base
from tests.features.offline import test_cursor_postgres

catalog_engine = test_cursor_postgres.catalog_engine


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as session:
        topic = Topic(name="Nature", slug="nature")
        session.add_all([
            Word(term="meadow", knowledge_level=1, topics=[topic]),
            Word(term="woodland", knowledge_level=1, topics=[topic]),
        ])
        session.commit()
        yield session
    engine.dispose()


def _update(word):
    return OfflineChange(
        id=uuid4(), entity="word", action="update", entity_id=word.id,
        before=word_data(word), data={"knowledge_level": 4},
    )


def test_independent_uploads_commit_and_retry_even_if_another_edit_is_rejected(db):
    words = db.scalars(select(Word).order_by(Word.id)).all()
    absent = OfflineChange(id=uuid4(), entity="word", action="update", entity_id=100,
                           before=word_data(words[0]), data={"knowledge_level": 4})
    valid = OfflineChange(id=uuid4(), entity="word", action="update", entity_id=words[1].id,
                          before=word_data(words[1]), data={"knowledge_level": 4})
    payload = OfflineChangeBatch(changes=[absent, valid])
    result = sync_change_batch(payload, db)
    assert [(item["change_id"], item["status"]) for item in result["results"]] == [
        (str(absent.id), 409), (str(valid.id), 200),
    ]
    assert result["results"][1]["result"]["entity_id"] == words[1].id
    assert sync_change_batch(payload, db) == result
    assert db.get(Word, words[1].id).knowledge_level == 4
    assert db.scalar(select(func.count()).select_from(OfflineReceipt)) == 1


def test_identity_requires_a_session_and_reports_unsupported_catalog(auth_db):
    with TestClient(app) as client:
        assert client.get("/api/offline/identity").status_code == 401
        token = create_session(auth_db)
        client.cookies.set("session", token)
        headers = {"X-CSRF-Token": build_csrf_token(settings.secret_key, token)}
        response = client.get("/api/offline/identity", headers=headers)
    assert response.status_code == 200
    assert response.json() == {"epoch": None}


@pytest.mark.parametrize("batch", [False, True])
def test_guarded_upload_rejects_unsupported_catalog_without_mutating(db, batch):
    word = db.scalar(select(Word).order_by(Word.id))
    change = _update(word)
    with pytest.raises(HTTPException) as error:
        if batch:
            sync_change_batch(OfflineChangeBatch(changes=[change]), db, catalog_epoch="a" * 32)
        else:
            sync_change(change, db, catalog_epoch="a" * 32)
    assert error.value.status_code == 409
    assert error.value.detail["code"] == "offline_catalog_mismatch"
    assert word.knowledge_level == 1
    assert db.scalar(select(func.count()).select_from(OfflineReceipt)) == 0


def test_batch_checks_epoch_again_after_a_committed_edit(db, monkeypatch):
    words = db.scalars(select(Word).order_by(Word.id)).all()
    changes = [_update(word) for word in words]
    expected = "a" * 32
    seen = []

    def require_epoch(session, epoch):
        assert session is db
        assert epoch == expected
        seen.append(session.scalar(select(func.count()).select_from(OfflineReceipt)))
        if len(seen) > 1:
            raise HTTPException(409, {"code": "offline_catalog_mismatch"})

    monkeypatch.setattr(offline_router, "require_catalog_epoch", require_epoch)
    with pytest.raises(HTTPException) as error:
        sync_change_batch(OfflineChangeBatch(changes=changes), db, catalog_epoch=expected)

    assert error.value.status_code == 409
    assert error.value.detail["code"] == "offline_catalog_mismatch"
    assert seen == [0, 1]
    assert [word.knowledge_level for word in words] == [4, 1]
    assert db.scalar(select(func.count()).select_from(OfflineReceipt)) == 1


def test_postgres_guard_holds_catalog_epoch_until_upload_commits(catalog_engine, monkeypatch):
    new_epoch = uuid4().hex
    reseed = text("UPDATE offline_catalog_epoch SET epoch = :epoch WHERE singleton")
    apply_change = offline_router.apply_change

    def apply_while_reseed_waits(db, change, **options):
        with pytest.raises(OperationalError) as blocked, catalog_engine.begin() as other:
            other.execute(text("SET LOCAL lock_timeout = '200ms'"))
            other.execute(reseed, {"epoch": new_epoch})
        assert blocked.value.orig.sqlstate == "55P03"
        return apply_change(db, change, **options)

    with Session(catalog_engine, expire_on_commit=False) as db:
        word = Word(term="meadow", knowledge_level=1)
        db.add(word)
        db.commit()
        original_epoch = get_catalog_identity(db)["epoch"]
        assert original_epoch != new_epoch
        monkeypatch.setattr(offline_router, "apply_change", apply_while_reseed_waits)
        change = _update(word)
        assert sync_change(change, db, catalog_epoch=original_epoch)["entity_id"] == word.id
        assert db.get(OfflineReceipt, str(change.id)) is not None
        with catalog_engine.begin() as other:
            other.execute(reseed, {"epoch": new_epoch})
        assert get_catalog_identity(db) == {"epoch": new_epoch}
        with pytest.raises(HTTPException) as error:
            sync_change(change, db, catalog_epoch=original_epoch)
        assert error.value.status_code == 409
        assert error.value.detail["code"] == "offline_catalog_mismatch"
