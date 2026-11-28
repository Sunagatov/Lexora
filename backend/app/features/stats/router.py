from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session

from app.features.offline.cursor import (
    lock_catalog_identity,
    require_catalog_checkpoint,
    require_catalog_epoch,
)
from app.features.stats.entries import (
    LibraryGap,
    RevisitGroup,
    list_library_gap,
    list_revisit_words,
    load_revisit_practice,
)
from app.features.stats.recall import (
    RecallBatch,
    get_due_recall_words,
    get_offline_practice_snapshot,
    get_recall_history,
    save_recall_attempts,
)
from app.features.stats.schemas import (
    LearningStatsResponse,
    LibraryStatsResponse,
    StatsEntryPage,
    StatsResponse,
    UsageEventCreate,
)
from app.features.stats.service import (
    compute_learning_stats,
    compute_library_stats,
    compute_stats,
    record_usage_event,
)
from app.features.words.schemas import WordResponse
from app.shared.deps import get_db

router = APIRouter(prefix="/api/stats", tags=["stats"])
StatsDB = Annotated[Session, Depends(get_db)]


@router.get("", response_model=StatsResponse)
def get_stats(db: StatsDB) -> StatsResponse:
    return compute_stats(db)


@router.get("/learning", response_model=LearningStatsResponse)
def get_learning_stats(db: StatsDB) -> LearningStatsResponse:
    return compute_learning_stats(db)


@router.get("/library", response_model=LibraryStatsResponse)
def get_library_stats(db: StatsDB) -> LibraryStatsResponse:
    return compute_library_stats(db)


@router.get("/library/entries", response_model=StatsEntryPage)
def get_library_entries(db: StatsDB, gap: LibraryGap, page: Annotated[int, Query(ge=1, le=100_000)] = 1) -> StatsEntryPage:
    return list_library_gap(db, gap, page)


@router.get("/learning/revisit", response_model=StatsEntryPage)
def get_revisit_entries(db: StatsDB, group: RevisitGroup, page: Annotated[int, Query(ge=1, le=100_000)] = 1) -> StatsEntryPage:
    return list_revisit_words(db, group, page)


@router.get("/learning/revisit/practice", response_model=list[WordResponse])
def get_revisit_practice(db: StatsDB, group: RevisitGroup, page: Annotated[int, Query(ge=1, le=100_000)] = 1) -> list[WordResponse]:
    return load_revisit_practice(db, group, page)


@router.get("/learning/recall")
def get_recall_attempts(db: StatsDB):
    return get_recall_history(db)


@router.get("/learning/offline-practice")
def get_offline_practice(db: StatsDB):
    return get_offline_practice_snapshot(db)


@router.post("/learning/recall")
def post_recall_attempts(
    payload: RecallBatch,
    db: StatsDB,
    catalog_epoch: Annotated[str | None, Header(alias="X-Lexora-Catalog-Epoch")] = None,
    catalog_revision: Annotated[str | None, Header(alias="X-Lexora-Catalog-Revision")] = None,
    catalog_checkpoint: Annotated[str | None, Header(alias="X-Lexora-Catalog-Checkpoint")] = None,
):
    bound = require_catalog_epoch(db, catalog_epoch)
    require_catalog_checkpoint(db, catalog_epoch, catalog_revision, catalog_checkpoint)
    return save_recall_attempts(db, payload, require_word_origin=bound or lock_catalog_identity(db) is not None)


@router.get("/learning/recall/due", response_model=list[WordResponse])
def get_recall_due(db: StatsDB) -> list[WordResponse]:
    return get_due_recall_words(db)


@router.post("/usage", status_code=204)
def post_usage_event(payload: UsageEventCreate, db: StatsDB) -> None:
    record_usage_event(db, payload)
    db.commit()
