from __future__ import annotations

from sqlalchemy.orm import Session

from app.features.topics.schemas import TopicSidebarStatsResponse
from app.features.words.api import count_active_words, list_topic_progress


def compute_topic_sidebar_stats(db: Session) -> TopicSidebarStatsResponse:
    total_words = count_active_words(db)
    counts = {}
    progress = {}
    for topic_id, total, delta, rated in list_topic_progress(db):
        counts[topic_id] = total
        if rated:
            progress[topic_id] = round(delta * 100 / (3 * rated))
    return TopicSidebarStatsResponse(total_words=total_words, topic_counts=counts, topic_progress=progress)
