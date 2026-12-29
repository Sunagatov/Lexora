from __future__ import annotations

from app.features.words.domain import (
    assert_word_restore_allowed,
    existing_normalized_terms,
    lock_word_identities,
)
from app.features.words.enrichment import clean_word_entries, visible_topic_ids
from app.features.words.multivalue import sync_word_multivalue_fields
from app.features.words.repository import (
    count_active_words,
    create_word,
    get_deleted_words,
    get_word_by_id_including_deleted,
    hard_delete_deleted_words,
    hard_delete_words_by_ids,
    list_active_word_topic_levels,
    restore_word,
    soft_delete_word,
    update_word,
)
from app.features.words.repository_queries import (
    has_word_definition,
    has_word_translation,
    readable_example_count,
    with_word_details,
)

__all__ = [
    "assert_word_restore_allowed",
    "clean_word_entries",
    "count_active_words",
    "create_word",
    "existing_normalized_terms",
    "get_deleted_words",
    "get_word_by_id_including_deleted",
    "hard_delete_deleted_words",
    "hard_delete_words_by_ids",
    "has_word_definition",
    "has_word_translation",
    "list_active_word_topic_levels",
    "lock_word_identities",
    "readable_example_count",
    "restore_word",
    "soft_delete_word",
    "sync_word_multivalue_fields",
    "update_word",
    "visible_topic_ids",
    "with_word_details",
]
