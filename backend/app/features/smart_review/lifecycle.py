from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import cast

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from app.features.languages.catalog import learning_language
from app.features.smart_review.exceptions import QueueItemNotFoundError, QueueNotActiveError
from app.features.smart_review.model import StudyQueue, StudyQueueItem
from app.features.words.model import Word
from app.shared.transaction_locks import lock_language_transaction


def queue_needs_regeneration(queue: StudyQueue) -> bool:
    if len(queue.items) != queue.total_count:
        return True
    return any(
        item.word is None
        or item.word.deleted_at is not None
        or not item.word.is_active
        for item in queue.items
    )


def complete_queue_item(db, item_id: int) -> StudyQueue:
    lock_language_transaction(db, 71001, learning_language(db))
    if isinstance(db, Session):
        item = db.get(StudyQueueItem, item_id, populate_existing=True)
    else:
        item = db.get(StudyQueueItem, item_id)
    if item is None:
        raise QueueItemNotFoundError

    queue: StudyQueue | None = cast(StudyQueue | None, db.get(StudyQueue, item.queue_id, populate_existing=True)
                                    if isinstance(db, Session) else db.get(StudyQueue, item.queue_id))
    now = datetime.now(UTC)
    if queue is None or not queue.is_active:
        raise QueueNotActiveError
    expires_at = queue.expires_at
    # SQLite reads UTC timestamps back without timezone information.
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at <= now or (getattr(queue, "language", None) or "en") != learning_language(db):
        raise QueueNotActiveError

    word = db.get(Word, item.word_id, populate_existing=True) if isinstance(db, Session) else db.get(Word, item.word_id)
    if word is None or word.deleted_at is not None or not word.is_active:
        raise QueueNotActiveError

    if not item.is_completed:
        # Claim completion once, then increment in SQL rather than writing a
        # counter computed from a potentially stale ORM object in another request.
        claimed = db.scalar(
            update(StudyQueueItem)
            .where(StudyQueueItem.id == item_id, StudyQueueItem.is_completed.is_(False))
            .values(is_completed=True, completed_at=now)
            .returning(StudyQueueItem.id)
        )
        if claimed is not None:
            db.execute(
                update(StudyQueue)
                .where(StudyQueue.id == item.queue_id)
                .values(completed_count=StudyQueue.completed_count + 1)
            )
            db.commit()
        db.refresh(item)
        db.refresh(queue)

    return queue


def deactivate_all_queues(db) -> None:
    for queue in cast(list[StudyQueue], list(db.scalars(select(StudyQueue).where(StudyQueue.is_active.is_(True), StudyQueue.language == learning_language(db))).all())):
        queue.is_active = False


def build_queue(selected_words: list, *, ttl_hours: int) -> StudyQueue:
    now = datetime.now(UTC)
    return StudyQueue(
        generated_at=now,
        expires_at=now + timedelta(hours=ttl_hours),
        is_active=True,
        total_count=len(selected_words),
        completed_count=0,
    )


def persist_queue(db, queue: StudyQueue, selected_words: list, *, log_audit_event_fn, cooldown_excluded_count: int) -> StudyQueue:
    db.add(queue)
    db.flush()

    for position, word in enumerate(selected_words):
        db.add(
            StudyQueueItem(
                queue_id=queue.id,
                word_id=word.id,
                position=position,
                is_completed=False,
                completed_at=None,
            )
        )

    db.commit()
    db.refresh(queue)
    log_audit_event_fn(
        "smart_review_queue_generated",
        queue_id=queue.id,
        total_count=queue.total_count,
        expires_at=queue.expires_at.isoformat(),
        cooldown_excluded_count=cooldown_excluded_count,
    )
    return queue


def load_active_queue(db) -> StudyQueue | None:
    now = datetime.now(UTC)
    return cast(
        StudyQueue | None,
        db.scalar(
            select(StudyQueue)
            .where(StudyQueue.language == learning_language(db))
            .where(StudyQueue.is_active.is_(True))
            .where(StudyQueue.expires_at > now)
            .options(selectinload(StudyQueue.items).selectinload(StudyQueueItem.word))
            .order_by(StudyQueue.generated_at.desc())
        ),
    )


def load_active_queue_lightweight(db) -> StudyQueue | None:
    """Load active queue without eager-loading items/words (for regeneration checks)."""
    now = datetime.now(UTC)
    return cast(
        StudyQueue | None,
        db.scalar(
            select(StudyQueue)
            .where(StudyQueue.language == learning_language(db))
            .where(StudyQueue.is_active.is_(True))
            .where(StudyQueue.expires_at > now)
            .order_by(StudyQueue.generated_at.desc())
        ),
    )


def queue_needs_regeneration_sql(db, queue_id: int, total_count: int) -> bool:
    """Check if any queue item references a deleted/inactive word, or if items were removed."""
    item_count = db.scalar(
        select(func.count()).select_from(StudyQueueItem).where(StudyQueueItem.queue_id == queue_id)
    )
    if item_count != total_count:
        return True

    stmt = (
        select(StudyQueueItem.id)
        .outerjoin(Word, StudyQueueItem.word_id == Word.id)
        .where(StudyQueueItem.queue_id == queue_id)
        .where(
            (Word.id.is_(None))
            | (Word.deleted_at.is_not(None))
            | (Word.is_active.is_(False))
        )
        .limit(1)
    )
    return db.scalar(stmt) is not None
