import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.features.offline.service import OfflineChange, apply_change, word_data
from app.features.words.domain import lock_word_identities
from app.features.words.model import Word
from app.features.words.repository import get_word_by_id, update_word
from app.features.words.schemas import WordUpdate
from tests.features.words.test_stale_writes import seed


def test_offline_conflict_guard_uses_the_locked_current_row(concurrency_engine):
    engine = concurrency_engine
    word_id = seed(engine)
    with Session(engine) as stale, Session(engine) as other:
        cached = get_word_by_id(stale, word_id)
        change = OfflineChange(id=uuid4(), entity="word", action="update", entity_id=word_id,
                               before=word_data(cached), data={"knowledge_level": 5})
        update_word(other, get_word_by_id(other, word_id), WordUpdate(knowledge_level=4))
        with pytest.raises(HTTPException) as error:
            apply_change(stale, change)
        assert error.value.status_code == 409
        stale.rollback()
    with Session(engine) as verify:
        assert verify.get(Word, word_id).knowledge_level == 4


def test_offline_waiting_writer_does_not_hold_the_word_row(concurrency_engine):
    engine = concurrency_engine
    if engine.dialect.name != "postgresql":
        return  # PostgreSQL row/advisory order; SQLite uses its single writer lock.
    word_id = seed(engine)
    with Session(engine) as db:
        before = word_data(get_word_by_id(db, word_id))
    change = OfflineChange(id=uuid4(), entity="word", action="update", entity_id=word_id,
                           before=before, data={"knowledge_level": 4})
    backend_pid = []

    def offline():
        with Session(engine) as db:
            db.execute(text("SET LOCAL statement_timeout=5000"))
            backend_pid.append(db.scalar(text("SELECT pg_backend_pid()")))
            return apply_change(db, change)

    with ThreadPoolExecutor(max_workers=1) as pool:
        with Session(engine) as owner:
            lock_word_identities(owner)
            pending = pool.submit(offline)
            try:
                deadline = time.monotonic()+3
                with engine.connect() as observer:
                    while time.monotonic() < deadline:
                        if backend_pid and observer.scalar(text(
                            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=:pid AND wait_event_type='Lock')"
                        ), {"pid":backend_pid[0]}):
                            break
                        observer.rollback()  # Refresh the activity snapshot each time.
                        time.sleep(0.01)
                    else:
                        raise AssertionError("Offline writer did not wait for the held feature lock")
                # The online lock holder must still be able to reach its row.
                # Row-first offline locking creates a deadlock at this point.
                with owner.begin_nested():
                    owner.execute(select(Word.id).where(Word.id == word_id).with_for_update(nowait=True))
            finally:
                owner.rollback()
        assert pending.result(timeout=6)["entity_id"] == word_id
