from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.features.topics.model
import app.features.words.model  # noqa: F401 - registers Word in SQLAlchemy metadata
from app.features.topics import service as topic_service
from app.features.topics.model import Topic
from app.features.words.model import Word
from app.shared.db import Base


def _make_session():
    engine = create_engine("sqlite+pysqlite:///:memory:")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def test_compute_topic_sidebar_stats_aggregates_by_topic_tree() -> None:
    db = _make_session()

    parent = Topic(name="Parent", slug="parent", is_active=True)
    child = Topic(name="Child", slug="child", parent_topic=parent, is_active=True)
    sibling = Topic(name="Sibling", slug="sibling", parent_topic=parent, is_active=True)
    db.add_all([parent, child, sibling])
    db.flush()

    db.add_all([
        Word(term="alpha", knowledge_level=4, topics=[child]),
        Word(term="beta", knowledge_level=3, topics=[sibling]),
        Word(term="gamma", knowledge_level=1, topics=[child, sibling]),
    ])
    db.commit()

    result = topic_service.compute_topic_sidebar_stats(db)

    assert result.total_words == 3
    assert result.topic_counts[parent.id] == 3
    assert result.topic_counts[child.id] == 2
    assert result.topic_counts[sibling.id] == 2
    assert result.topic_progress[parent.id] == 56
    assert result.topic_progress[child.id] == 50
    assert result.topic_progress[sibling.id] == 33


def test_subtrees_terminate_at_cycles_and_exclude_other_languages() -> None:
    import pytest

    from app.features.topics.repository import get_active_subtree_topic_ids
    from app.features.topics.rules import InvalidTopicParentError, assert_topic_parent_valid

    with _make_session() as db:
        parent = Topic(name="Parent", slug="parent")
        child = Topic(name="Child", slug="child", parent_topic=parent)
        foreign = Topic(name="Other", slug="other", language="es", parent_topic=parent)
        db.add_all([parent, child, foreign, Word(term="shared", topics=[parent, child])])
        db.flush()
        parent.parent_topic_id = child.id
        db.commit()
        assert sorted(get_active_subtree_topic_ids(db, [parent.id, child.id])) == sorted([parent.id, child.id])
        result = topic_service.compute_topic_sidebar_stats(db)
        assert result.topic_counts == {parent.id: 1, child.id: 1}
        with pytest.raises(InvalidTopicParentError, match="circular"):
            assert_topic_parent_valid(db, child.id)


def test_sidebar_preserves_empty_topics_and_omits_parked_progress(concurrency_engine):
    from datetime import UTC, datetime

    from sqlalchemy.orm import Session

    with Session(concurrency_engine) as db:
        parent = Topic(name="Parent", slug="parent")
        child = Topic(name="Child", slug="child", parent_topic=parent)
        empty = Topic(name="Empty", slug="empty")
        removed = Topic(name="Deleted", slug="gone", deleted_at=datetime.now(UTC))
        db.add_all([
            Word(term="both", knowledge_level=3, topics=[parent, child]),
            Word(term="parked", knowledge_level=5, topics=[child]),
            Word(term="trashed", knowledge_level=4, topics=[empty], deleted_at=datetime.now(UTC)),
            Word(term="foreign", language="es", topics=[empty]),
            Word(term="hidden", topics=[removed]),
        ])
        db.flush()
        result = topic_service.compute_topic_sidebar_stats(db)
        assert result.total_words == 3
        assert result.topic_counts == {parent.id: 2, child.id: 2, empty.id: 0}
        assert result.topic_progress == {parent.id: 67, child.id: 67}
