from __future__ import annotations

from app.features.topics.api import get_active_topic_or_none
from app.features.words.ai_curation.common import AiCurationImportError


def resolve_topic_ref(
    db,
    ref,
    created_topics: dict[str, object],
):
    if ref.topic_id is not None:
        topic = get_active_topic_or_none(db, ref.topic_id)
        if topic is None:
            raise AiCurationImportError(f"Referenced topic {ref.topic_id} not found")
        return topic

    topic = created_topics.get(ref.client_key or "")
    if topic is None:
        raise AiCurationImportError(f"Referenced client_key '{ref.client_key}' was not created in topic_operations")
    return topic
