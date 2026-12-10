import pytest
from sqlalchemy.orm import Session

from app.features.smart_review.exceptions import QueueNotActiveError
from app.features.smart_review.lifecycle import complete_queue_item
from app.features.smart_review.model import StudyQueue, StudyQueueItem
from tests.features.smart_review.test_completion_concurrency import seed_queue


def test_completion_rejects_a_queue_deactivated_after_it_was_loaded(concurrency_engine):
    engine = concurrency_engine
    queue_id, items = seed_queue(engine, 1)
    with Session(engine) as stale, Session(engine) as refresh:
        cached_queue = stale.get(StudyQueue, queue_id)
        cached_item = stale.get(StudyQueueItem, items[0])
        refreshed = refresh.get(StudyQueue, queue_id)
        refreshed.is_active = False
        refresh.commit()
        assert cached_queue.is_active and not cached_item.is_completed
        with pytest.raises(QueueNotActiveError):
            complete_queue_item(stale, items[0])
    with Session(engine) as verify:
        assert not verify.get(StudyQueueItem, items[0]).is_completed
        assert verify.get(StudyQueue, queue_id).completed_count == 0
