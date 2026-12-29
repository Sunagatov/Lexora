"""Lifecycle decisions must use the relationships committed by other devices."""
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.features.topics.exceptions import (
    InvalidTopicParentError,
    MissingTopicsError,
    TopicNameConflictError,
)
from app.features.topics.model import Topic
from app.features.topics.repository import get_topic_by_id_with_words
from app.features.topics.schemas import TopicUpdate
from app.features.topics.service import delete_topic, restore_topic, update_topic
from app.features.trash.service import (
    RestoreWordTopicDeletedError,
    purge_trash,
    restore_word_from_trash,
)
from app.features.words.api import lock_word_identities
from app.features.words.model import Word
from app.features.words.repository import (
    get_word_by_id_including_deleted,
    soft_delete_word,
    update_word,
)
from app.features.words.schemas import WordUpdate


def seed(engine):
    with Session(engine) as db:
        first, second = Topic(name="Original", slug="original"), Topic(name="Other", slug="other")
        word = Word(term="fixture", language="en", topics=[first])
        db.add_all([word, second])
        db.commit()
        return first.id, second.id, word.id


def test_delete_topic_keeps_word_added_to_another_topic(concurrency_engine):
    engine = concurrency_engine
    topic_id, other_id, word_id = seed(engine)
    with Session(engine) as stale, Session(engine) as writer:
        topic = get_topic_by_id_with_words(stale, topic_id)
        assert [t.id for t in topic.words[0].topics] == [topic_id]
        update_word(writer, writer.get(Word, word_id), WordUpdate(topic_ids=[topic_id, other_id]))
        delete_topic(stale, topic)
    with Session(engine) as db:
        word = db.get(Word, word_id)
        assert word.deleted_at is None
        assert other_id in [t.id for t in word.topics if t.deleted_at is None]


def test_restore_word_rechecks_its_last_active_topic(concurrency_engine):
    engine = concurrency_engine
    topic_id, _, word_id = seed(engine)
    with Session(engine) as db:
        db.get(Word, word_id).deleted_at = datetime.now(UTC)
        db.commit()
    with Session(engine) as stale, Session(engine) as writer:
        word = get_word_by_id_including_deleted(stale, word_id)
        assert word.topics[0].deleted_at is None
        delete_topic(writer, get_topic_by_id_with_words(writer, topic_id))
        with pytest.raises(RestoreWordTopicDeletedError):
            restore_word_from_trash(stale, word_id)
    with Session(engine) as db:
        assert db.get(Word, word_id).deleted_at is not None


def test_rename_uses_current_name_when_deriving_slug(concurrency_engine):
    engine = concurrency_engine
    topic_id, _, _ = seed(engine)
    with Session(engine) as stale, Session(engine) as writer:
        topic = stale.get(Topic, topic_id)
        update_topic(writer, writer.get(Topic, topic_id), TopicUpdate(name="Renamed"))
        update_topic(stale, topic, TopicUpdate(name="Original"))
    with Session(engine) as db:
        topic = db.get(Topic, topic_id)
        assert (topic.name, topic.slug) == ("Original", "original")


def test_name_conflict_uses_other_topics_current_names(concurrency_engine):
    engine = concurrency_engine
    topic_id, other_id, _ = seed(engine)
    with Session(engine) as stale, Session(engine) as writer:
        cached = stale.get(Topic, topic_id)
        target = stale.get(Topic, other_id)
        update_topic(writer, writer.get(Topic, topic_id), TopicUpdate(name="Taken"))
        assert cached.name == "Original"
        with pytest.raises(TopicNameConflictError):
            update_topic(stale, target, TopicUpdate(name="Taken", slug="different-slug"))


def test_restore_child_rechecks_the_parents_deleted_state(concurrency_engine):
    engine = concurrency_engine
    parent_id, child_id, _ = seed(engine)
    with Session(engine) as db:
        child = db.get(Topic, child_id)
        child.parent_topic_id = parent_id
        child.deleted_at = datetime.now(UTC)
        db.commit()
    with Session(engine) as stale, Session(engine) as writer:
        parent = stale.get(Topic, parent_id)
        child = stale.get(Topic, child_id)
        delete_topic(writer, get_topic_by_id_with_words(writer, parent_id))
        assert parent.deleted_at is None
        with pytest.raises(InvalidTopicParentError):
            restore_topic(stale, child)


@pytest.mark.parametrize("concurrency_engine", ["postgresql"], indirect=True)
def test_purge_waits_for_inflight_restore_before_selecting_deletions(concurrency_engine):
    engine = concurrency_engine
    topic_id, _, word_id = seed(engine)
    with Session(engine) as db:
        delete_topic(db, get_topic_by_id_with_words(db, topic_id))
    backend_pid = []

    def purge():
        with Session(engine) as db:
            db.execute(text("SET LOCAL statement_timeout=5000"))
            backend_pid.append(db.scalar(text("SELECT pg_backend_pid()")))
            purge_trash(db, force=True)

    with ThreadPoolExecutor(max_workers=1) as pool:
        with Session(engine) as owner:
            lock_word_identities(owner)
            pending = pool.submit(purge)
            try:
                with engine.connect() as observer:
                    deadline = time.monotonic() + 3
                    while time.monotonic() < deadline:
                        if backend_pid and observer.scalar(text(
                            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=:pid AND wait_event_type='Lock')"
                        ), {"pid": backend_pid[0]}):
                            break
                        observer.rollback()
                        time.sleep(0.01)
                    else:
                        raise AssertionError("Purge did not wait for the in-flight restore's writer lock")
                restore_topic(owner, owner.get(Topic, topic_id), restore_words=True)
            finally:
                owner.rollback()
        pending.result(timeout=6)
    with Session(engine) as db:
        assert db.get(Topic, topic_id).deleted_at is None
        assert db.get(Word, word_id).deleted_at is None


def test_stale_editor_cannot_write_to_a_word_in_trash(concurrency_engine):
    _, _, word_id = seed(concurrency_engine)
    with Session(concurrency_engine) as stale, Session(concurrency_engine) as writer:
        word = stale.get(Word, word_id)
        soft_delete_word(writer, writer.get(Word, word_id))
        with pytest.raises(HTTPException) as error:
            update_word(stale, word, WordUpdate(knowledge_level=4, notes="outdated edit"))
        assert error.value.status_code == 404
    with Session(concurrency_engine) as db:
        saved = db.get(Word, word_id)
        assert saved.deleted_at is not None and saved.notes is None


def test_stale_editor_cannot_move_a_word_to_a_removed_topic(concurrency_engine):
    original_id, target_id, word_id = seed(concurrency_engine)
    with Session(concurrency_engine) as stale, Session(concurrency_engine) as writer:
        word = stale.get(Word, word_id)
        target = stale.get(Topic, target_id)
        delete_topic(writer, get_topic_by_id_with_words(writer, target_id))
        assert target.deleted_at is None
        with pytest.raises(MissingTopicsError):
            update_word(stale, word, WordUpdate(topic_ids=[target_id], notes="outdated edit"))
    with Session(concurrency_engine) as db:
        saved = db.get(Word, word_id)
        assert [topic.id for topic in saved.topics] == [original_id]
        assert saved.notes is None


@pytest.mark.parametrize("action", ["update", "delete", "restore"])
def test_stale_topic_request_cannot_override_a_completed_transition(concurrency_engine, action):
    topic_id, other_id, word_id = seed(concurrency_engine)
    with Session(concurrency_engine) as stale, Session(concurrency_engine) as writer:
        topic = writer.get(Topic, topic_id)
        if action == "restore":
            delete_topic(writer, topic)
        else:
            update_word(writer, writer.get(Word, word_id), WordUpdate(topic_ids=[topic_id, other_id]))
        cached = stale.get(Topic, topic_id)
        if action == "restore":
            restore_topic(writer, topic, restore_words=False)
        else:
            delete_topic(writer, topic, delete_words=False)
        with pytest.raises(HTTPException) as error:
            if action == "update":
                update_topic(stale, cached, TopicUpdate(name="Stale"))
            elif action == "delete":
                delete_topic(stale, cached, delete_words=True)
            else:
                restore_topic(stale, cached, restore_words=True)
        assert error.value.status_code == 404
    with Session(concurrency_engine) as db:
        assert db.get(Topic, topic_id).name == "Original"
        assert (db.get(Word, word_id).deleted_at is not None) == (action == "restore")


def test_topic_lifecycle_leaves_foreign_library_words_alone(concurrency_engine):
    topic_id, _, word_id = seed(concurrency_engine)
    with Session(concurrency_engine) as db:
        topic = db.get(Topic, topic_id)
        foreign = Word(term="parque", language="es", topics=[topic])
        db.add(foreign)
        db.commit()
        delete_topic(db, topic, delete_words=True)
        assert foreign.deleted_at is None
        foreign.deleted_at = datetime.now(UTC)
        foreign.deleted_via_topic_id = topic_id
        db.commit()
        restore_topic(db, topic, restore_words=True)
        assert foreign.deleted_at is not None
        assert db.get(Word, word_id).deleted_at is None


def test_purge_keeps_foreign_word_even_when_only_link_is_stale(concurrency_engine):
    topic_id, _, _ = seed(concurrency_engine)
    with Session(concurrency_engine) as db:
        topic = db.get(Topic, topic_id)
        delete_topic(db, topic)
        foreign = Word(term="parque", language="es", topics=[topic])
        db.add(foreign)
        db.commit()
        foreign_id = foreign.id
        purge_trash(db, force=True)
    with Session(concurrency_engine) as db:
        assert db.get(Word, foreign_id) is not None
        assert db.get(Topic, topic_id) is None


def test_foreign_topic_cannot_justify_a_word_restore(concurrency_engine):
    _, _, word_id = seed(concurrency_engine)
    with Session(concurrency_engine) as db:
        word = db.get(Word, word_id)
        word.topics = [Topic(name="Lugares", slug="lugares", language="es")]
        db.commit()
        soft_delete_word(db, word)
        with pytest.raises(RestoreWordTopicDeletedError):
            restore_word_from_trash(db, word_id)
