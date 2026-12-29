from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.features.languages.catalog import learning_language
from app.features.smart_review.exceptions import QueueItemNotFoundError, QueueNotActiveError
from app.features.smart_review.model import StudyQueue, StudyQueueItem
from app.features.smart_review.schemas import ReviewCompletionResponse, StudyQueueResponse
from app.features.smart_review.service import (
    complete_queue_item,
    generate_queue,
    get_or_create_active_queue,
)
from app.features.words.model import Word
from app.shared.config import settings
from app.shared.deps import Database

router = APIRouter(prefix="/api/smart-review", tags=["smart-review"])


def _load_queue(db: Session, queue_id: int) -> StudyQueue | None:
    word_loader = selectinload(StudyQueue.items).selectinload(StudyQueueItem.word)
    queue = db.scalar(
        select(StudyQueue)
        .where(StudyQueue.id == queue_id)
        .where(StudyQueue.language == learning_language(db))
        .options(
            word_loader.selectinload(Word.topics),
            word_loader.selectinload(Word.translation_items),
            word_loader.selectinload(Word.example_items),
            word_loader.selectinload(Word.synonym_items),
            word_loader.selectinload(Word.antonym_items),
            word_loader.selectinload(Word.collocation_items),
            word_loader.selectinload(Word.confusable_items),
            word_loader.joinedload(Word.verb_form),
        )
    )
    if queue is not None and any(item.word is None or item.word.language != queue.language for item in queue.items):
        return None
    return queue


@router.get("", response_model=StudyQueueResponse)
def get_active_queue(db: Database) -> StudyQueueResponse:
    queue = get_or_create_active_queue(db)
    if queue is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Smart Review is disabled")
    loaded = _load_queue(db, queue.id)
    if loaded is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Queue not found")
    return StudyQueueResponse.from_queue(loaded)


@router.post("/refresh", response_model=StudyQueueResponse)
def refresh_queue(db: Database) -> StudyQueueResponse:
    """Discard the current queue and generate a fresh one."""
    if not settings.smart_review_enabled:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Smart Review is disabled",
    )
    queue = generate_queue(db)
    loaded = _load_queue(db, queue.id)
    if loaded is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Queue not found")
    return StudyQueueResponse.from_queue(loaded)


@router.post("/items/{item_id}/complete", response_model=StudyQueueResponse | ReviewCompletionResponse)
def complete_item(item_id: int, db: Database, compact: bool = False) -> StudyQueueResponse | ReviewCompletionResponse:
    try:
        queue = complete_queue_item(db, item_id)
    except QueueItemNotFoundError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Queue item not found")
    except QueueNotActiveError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Queue not found or inactive")
    if compact:
        item = db.get(StudyQueueItem, item_id)
        return ReviewCompletionResponse(
            queue_id=queue.id, item_id=item_id,
            completed_count=queue.completed_count, completed_at=item.completed_at,
        )
    loaded = _load_queue(db, queue.id)
    if loaded is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Queue not found")
    return StudyQueueResponse.from_queue(loaded)
