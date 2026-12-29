"""Guard bounded SQL round trips and lean candidate loading on real databases."""
from datetime import UTC, datetime, timedelta

from sqlalchemy import event, inspect
from sqlalchemy.orm import Session

from app.features.preferences.schemas import WordMixPreferences
from app.features.smart_review.model import StudyQueue, StudyQueueItem
from app.features.smart_review.router import _load_queue
from app.features.smart_review.schemas import StudyQueueResponse
from app.features.smart_review.selection import pick_configured_words
from app.features.topics.model import Topic
from app.features.words.model import Word, WordVerbForm
from app.features.words.repository import get_all_words
from app.features.words.schemas import WordResponse


def seed(engine, size=30):
    with Session(engine) as db:
        topic = Topic(name="fixture", slug="fixture", language="en")
        words = [Word(term=f"word-{i}", language="en", knowledge_level=1,
                      definition="x" * 10000, topics=[topic],
                      verb_form=WordVerbForm(past_simple="fixture")) for i in range(size)]
        queue = StudyQueue(language="en", expires_at=datetime.now(UTC) + timedelta(days=1),
                           total_count=size, completed_count=0, is_active=True)
        db.add_all([queue, *words])
        db.flush()
        db.add_all([StudyQueueItem(queue_id=queue.id, word_id=w.id, position=i,
                                  is_completed=False) for i,w in enumerate(words)])
        db.commit()
        return queue.id


def test_list_and_queue_load_scalars_without_extra_round_trips(concurrency_engine):
    engine = concurrency_engine
    queue_id = seed(engine)
    statements = []

    def record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        with Session(engine) as db:
            words,total = get_all_words(db, page=1, page_size=20)
            serialized = [WordResponse.from_word(word) for word in words]
            assert len(serialized) == 20 and total == 30
            assert all(word.verb_form.past_simple == "fixture" for word in serialized)
            assert len(statements) <= 9
        statements.clear()
        with Session(engine) as db:
            response = StudyQueueResponse.from_queue(_load_queue(db, queue_id))
            assert len(response.items) == 30
            assert len(statements) <= 10
    finally:
        event.remove(engine, "before_cursor_execute", record)


def test_topic_balancing_does_not_load_every_candidates_content(concurrency_engine):
    engine = concurrency_engine
    seed(engine)
    with Session(engine) as db:
        preferences = WordMixPreferences(size=10, levels=[1], balance_topics=True, cooldown_days=0)
        selected = pick_configured_words(db, preferences)
        assert len(selected) == len({word.id for word in selected}) == 10
        assert all("definition" in inspect(word).unloaded for word in selected)
        assert all("part_of_speech" in inspect(word).unloaded for word in selected)
        assert all(word.topics for word in selected)


def test_balancing_materializes_only_selected_words(concurrency_engine):
    seed(concurrency_engine, size=30)
    with Session(concurrency_engine) as db:
        loaded = []
        event.listen(db, "loaded_as_persistent", lambda _, row: loaded.append(row.id) if isinstance(row, Word) else None)
        selected = pick_configured_words(db, WordMixPreferences(size=5, levels=[1], cooldown_days=0))
        assert len(selected) == 5
        assert sorted(loaded) == sorted(word.id for word in selected)
