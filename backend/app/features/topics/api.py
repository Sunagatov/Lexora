from __future__ import annotations

from sqlalchemy.orm import Session

from app.features.topics.model import Topic
from app.features.topics.repository import (
    count_active_topics,
    find_active_topic_by_exact_name,
    find_active_topic_by_slug,
    find_deleted_topic_by_exact_name,
    find_deleted_topic_by_slug,
    get_active_subtree_topic_ids,
    get_active_topic_or_none,
    get_all_topics,
    get_deleted_topics,
    get_topic_by_id,
    get_topic_by_id_including_deleted,
    hard_delete_topics_by_ids,
    list_active_topics_page_rows,
    list_deleted_topics_for_purge,
    soft_delete_topic,
)
from app.features.topics.service import (
    create_topic,
    create_topic_draft,
    create_topic_from_values,
    restore_topic,
    update_topic,
)
from app.features.topics.service import (
    delete_topic as delete_topic_checked,
)

__all__ = [
    "count_active_topics",
    "create_topic",
    "create_topic_draft",
    "create_topic_from_values",
    "delete_topic",
    "delete_topic_checked",
    "find_active_topic_by_exact_name",
    "find_active_topic_by_slug",
    "find_deleted_topic_by_exact_name",
    "find_deleted_topic_by_slug",
    "get_active_subtree_topic_ids",
    "get_active_topic_or_none",
    "get_all_topics",
    "get_deleted_topics",
    "get_topic_by_id",
    "get_topic_by_id_including_deleted",
    "hard_delete_topics_by_ids",
    "list_active_topics_page_rows",
    "list_deleted_topics_for_purge",
    "restore_topic",
    "soft_delete_topic",
    "update_topic",
]


def delete_topic(db: Session, topic: Topic, *, delete_words: bool = False) -> Topic:
    return soft_delete_topic(db, topic, delete_words=delete_words)
