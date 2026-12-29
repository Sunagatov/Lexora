from __future__ import annotations

from typing import cast

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.features.languages.catalog import learning_language
from app.features.topics.exceptions import (
    InvalidTopicNameError,
    InvalidTopicParentError,
    MissingTopicsError,
    TopicHasActiveChildrenError,
    TopicNameConflictError,
    TopicSlugConflictError,
)
from app.features.topics.model import Topic
from app.features.topics.repository import refresh_topic_for_write, soft_delete_topic
from app.features.topics.repository import restore_topic as persist_topic_restore
from app.features.topics.repository import update_topic as persist_topic_update
from app.features.topics.rules import (
    assert_active_topic_name_available,
    assert_slug_available,
    assert_topic_has_no_active_children,
    assert_topic_parent_valid,
    assert_topics_exist,
    build_topic_slug,
)
from app.features.topics.schemas import TopicCreate, TopicUpdate
from app.features.topics.sidebar_stats import (
    compute_topic_sidebar_stats,
)
from app.features.words.api import assert_word_restore_allowed, lock_word_identities
from app.shared.transaction_locks import lock_language_transaction

__all__ = [
    "InvalidTopicNameError",
    "InvalidTopicParentError",
    "MissingTopicsError",
    "TopicHasActiveChildrenError",
    "TopicNameConflictError",
    "TopicSlugConflictError",
    "assert_active_topic_name_available",
    "assert_slug_available",
    "assert_topic_has_no_active_children",
    "assert_topic_parent_valid",
    "assert_topics_exist",
    "build_topic_slug",
    "compute_topic_sidebar_stats",
    "create_topic",
    "create_topic_draft",
    "create_topic_from_values",
    "delete_topic",
    "restore_topic",
    "update_topic",
]


def _lock_topic_mutation(
    db: Session, topic: Topic | None = None, *, with_words: bool = False, restoring: bool = False
) -> None:
    # Topic lifecycle operations affect word relationships too. Match offline
    # sync/import order and refresh only after both locks have been acquired.
    lock_word_identities(db)
    lock_language_transaction(db, 71002, learning_language(db))
    if topic is None:
        return
    current = refresh_topic_for_write(db, topic, with_words=with_words)
    if current is None or (current.deleted_at is not None) != restoring:
        raise HTTPException(404, "Deleted topic not found" if restoring else "Topic not found")


def _build_topic_create_payload(
    *,
    name: str,
    description: str | None = None,
    parent_topic_id: int | None = None,
    is_active: bool = True,
) -> TopicCreate:
    return TopicCreate(
        name=name,
        description=description,
        parent_topic_id=parent_topic_id,
        is_active=is_active,
    )


def create_topic(db: Session, payload: TopicCreate, *, commit: bool = True) -> Topic:
    _lock_topic_mutation(db)
    if getattr(payload, "language", None) is not None and payload.language != learning_language(db):
        raise HTTPException(400, "Topic language must match the selected learning language")
    server_slug = build_topic_slug(payload.name)
    assert_active_topic_name_available(db, payload.name)
    assert_slug_available(db, server_slug)
    assert_topic_parent_valid(db, payload.parent_topic_id)
    topic = Topic(
        language=learning_language(db),
        name=payload.name,
        slug=server_slug,
        description=payload.description,
        parent_topic_id=payload.parent_topic_id,
        is_active=payload.is_active,
    )
    db.add(topic)
    if commit:
        db.commit()
        db.refresh(topic)
    else:
        db.flush()
    return topic


def create_topic_draft(
    db: Session,
    *,
    name: str,
    description: str | None = None,
    parent_topic_id: int | None = None,
    is_active: bool = True,
) -> Topic:
    return create_topic(
        db,
        _build_topic_create_payload(
            name=name,
            description=description,
            parent_topic_id=parent_topic_id,
            is_active=is_active,
        ),
        commit=False,
    )


def create_topic_from_values(
    db: Session,
    *,
    name: str,
    description: str | None = None,
    parent_topic_id: int | None = None,
    is_active: bool = True,
    commit: bool = True,
) -> Topic:
    return create_topic(
        db,
        _build_topic_create_payload(
            name=name,
            description=description,
            parent_topic_id=parent_topic_id,
            is_active=is_active,
        ),
        commit=commit,
    )


def update_topic(db: Session, topic: Topic, payload: TopicUpdate, *, commit: bool = True) -> Topic:
    _lock_topic_mutation(db, topic)
    if payload.name is not None and payload.name != topic.name:
        name_value = cast(str, payload.name)
        assert_active_topic_name_available(db, name_value, exclude_topic_id=topic.id)

    if payload.slug is not None:
        if payload.slug != topic.slug:
            normalized_slug = build_topic_slug(payload.slug)
            payload.slug = normalized_slug
            assert_slug_available(db, normalized_slug, exclude_topic_id=topic.id)
    elif payload.name is not None and payload.name != topic.name:
        derived_slug = build_topic_slug(payload.name)
        assert_slug_available(db, derived_slug, exclude_topic_id=topic.id)
        payload.slug = derived_slug

    if "parent_topic_id" in payload.model_fields_set:
        assert_topic_parent_valid(db, payload.parent_topic_id, exclude_topic_id=topic.id)

    return persist_topic_update(db, topic, payload, commit=commit)


def restore_topic(db: Session, topic: Topic, restore_words: bool = False, *, commit: bool = True) -> Topic:
    _lock_topic_mutation(db, topic, with_words=restore_words, restoring=True)
    _assert_topic_parent_can_be_restored(db, topic)
    assert_active_topic_name_available(db, topic.name, exclude_topic_id=topic.id)
    if restore_words:
        for word in topic.words:
            if word.deleted_at is not None and word.deleted_via_topic_id == topic.id:
                assert_word_restore_allowed(db, word, restoring_topic_ids={topic.id})
    return persist_topic_restore(db, topic, restore_words=restore_words, commit=commit)


def _assert_topic_parent_can_be_restored(db: Session, topic: Topic) -> None:
    if topic.parent_topic_id is None:
        return
    parent = (db.get(Topic, topic.parent_topic_id, populate_existing=True)
              if isinstance(db, Session) else db.get(Topic, topic.parent_topic_id))
    if parent is None or parent.deleted_at is not None or parent.language != topic.language:
        raise InvalidTopicParentError(
            "Cannot restore subtopic while its parent topic is deleted. Restore the parent first."
        )


def delete_topic(db: Session, topic: Topic, *, delete_words: bool = False, commit: bool = True) -> Topic:
    _lock_topic_mutation(db, topic, with_words=True)
    assert_topic_has_no_active_children(db, topic.id)
    return soft_delete_topic(db, topic, delete_words=delete_words, commit=commit)
