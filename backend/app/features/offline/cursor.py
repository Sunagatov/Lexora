from re import fullmatch
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.features.offline.service import topic_data, word_data
from app.features.topics.model import Topic
from app.features.words.api import with_word_details
from app.features.words.model import Word
from app.shared.config import settings

MAX_CHANGED_ROWS = 4_000
PAGED_CHANGE_ROWS = 500
MAX_FORCED_ROWS_PER_PAGE = 500
CATALOG_MISMATCH = "offline_catalog_mismatch"
CatalogId = Annotated[int, Field(strict=True, ge=1, le=2_147_483_647)]
REVISION_PATTERN = r"(?:0|[1-9][0-9]{0,18})"
CHECKPOINT_PATTERN = r"[a-f0-9]{32}"
CatalogRevision = Annotated[str, Field(pattern=f"^{REVISION_PATTERN}$")]
CheckpointToken = Annotated[str, Field(pattern=f"^{CHECKPOINT_PATTERN}$")]


def lock_catalog_identity(db: Session) -> str | None:
    if db.get_bind().dialect.name == "postgresql" and db.scalar(text("""
        SELECT to_regclass('offline_catalog_epoch') IS NOT NULL
           AND to_regclass('offline_catalog_changes') IS NOT NULL
    """)):
        # Hold the identity stable through the caller's content and receipt commit.
        return db.scalar(text("SELECT epoch FROM offline_catalog_epoch WHERE singleton FOR SHARE"))
    return None


def _catalog_mismatch(message: str) -> HTTPException:
    return HTTPException(409, {"code": CATALOG_MISMATCH, "message": message})


def require_catalog_epoch(db: Session, epoch: str | None) -> bool:
    if epoch is None:
        return False
    if lock_catalog_identity(db) != epoch:
        raise _catalog_mismatch("The saved library belongs to a different catalog. Local changes are preserved.")
    return True


class CursorIdentity(BaseModel):
    epoch: str = Field(pattern=r"^[a-f0-9]{32}$")
    revision: CatalogRevision

    model_config = ConfigDict(extra="forbid", strict=True)


class CatalogCursor(CursorIdentity):
    version: int = Field(strict=True, ge=1, le=1)


class CatalogPosition(BaseModel):
    kind: Literal["topic", "word"]
    id: CatalogId

    model_config = ConfigDict(extra="forbid", strict=True)


class CatalogWatermark(BaseModel):
    revision: CatalogRevision
    checkpoint: CheckpointToken

    model_config = ConfigDict(extra="forbid", strict=True)


class CheckpointCursor(CursorIdentity):
    version: int = Field(strict=True, ge=2, le=2)
    checkpoint: CheckpointToken
    after: CatalogPosition | None = None
    read_through: CatalogWatermark | None = None


class CatalogChangeRequest(BaseModel):
    cursor: CatalogCursor | CheckpointCursor
    force_word_ids: list[CatalogId] = Field(default_factory=list, max_length=MAX_CHANGED_ROWS)
    force_topic_ids: list[CatalogId] = Field(default_factory=list, max_length=MAX_CHANGED_ROWS)

    model_config = ConfigDict(extra="forbid", strict=True)


def _checkpoint(db: Session, epoch: str, revision: int) -> str | None:
    if not revision:
        return epoch
    first = db.scalar(text("""
        SELECT checkpoint FROM offline_catalog_changes
        WHERE revision = :revision ORDER BY kind, entity_id LIMIT 1
    """), {"revision": revision})
    return first.hex if first else None


def _has_checkpoints(db: Session) -> bool:
    return bool(db.scalar(text("""
        SELECT EXISTS (
            SELECT FROM pg_attribute
            WHERE attrelid = to_regclass('offline_catalog_changes')
              AND attname = 'checkpoint' AND NOT attisdropped
        )
    """)))


def require_catalog_checkpoint(
    db: Session, epoch: str | None, revision: str | None, checkpoint: str | None,
) -> None:
    """Validate ancestry after locking the epoch, in the same write transaction."""
    if revision is None and checkpoint is None:
        return
    mismatch = "The server library history changed. Local changes are preserved."
    if (epoch is None or revision is None or checkpoint is None
            or not fullmatch(REVISION_PATTERN, revision) or not fullmatch(CHECKPOINT_PATTERN, checkpoint)):
        raise _catalog_mismatch(mismatch)
    revision_number = int(revision)
    if revision_number > 2**63 - 1 or not _has_checkpoints(db) or _checkpoint(db, epoch, revision_number) != checkpoint:
        raise _catalog_mismatch(mismatch)


def read_catalog_cursor(db: Session, *, version: int = 1) -> CatalogCursor | CheckpointCursor | None:
    if db.get_bind().dialect.name != "postgresql":
        return None
    installed = db.scalar(text("""
        SELECT to_regclass('offline_catalog_epoch') IS NOT NULL
           AND to_regclass('offline_catalog_changes') IS NOT NULL
    """))
    if not installed:
        return None
    row = db.execute(text("""
        SELECT epoch, coalesce((SELECT max(revision) FROM offline_catalog_changes), 0) AS revision
        FROM offline_catalog_epoch WHERE singleton
    """)).one_or_none()
    if row is None:
        return None
    if version == 2 and _has_checkpoints(db):
        checkpoint = _checkpoint(db, row.epoch, row.revision)
        if checkpoint:
            return CheckpointCursor(version=2, epoch=row.epoch, revision=str(row.revision), checkpoint=checkpoint)
    return CatalogCursor(version=1, epoch=row.epoch, revision=str(row.revision))


def _reseed() -> HTTPException:
    return HTTPException(409, {
        "code": "offline_cursor_reseed",
        "message": "Refresh the saved library before syncing again.",
    })


def catalog_changes(db: Session, payload: CatalogChangeRequest, *, cursor_version: int = 1) -> dict:
    """Read changes in the repeatable-read transaction opened by the caller."""
    known = payload.cursor
    current = read_catalog_cursor(db, version=max(known.version, cursor_version))
    if (not current or current.version != known.version or current.epoch != known.epoch
            or int(known.revision) > int(current.revision)):
        raise _reseed()

    if isinstance(known, CheckpointCursor):
        if not isinstance(current, CheckpointCursor):
            raise _reseed()
        return _paged_changes(db, payload, known, current)

    changed = db.execute(text("""
        SELECT DISTINCT kind, entity_id
        FROM offline_catalog_changes
        WHERE revision > :known_revision AND revision <= :current_revision
        LIMIT :scan_limit
    """), {
        "known_revision": int(known.revision),
        "current_revision": int(current.revision),
        "scan_limit": MAX_CHANGED_ROWS + 1,
    }).all()

    word_ids = set(payload.force_word_ids)
    topic_ids = set(payload.force_topic_ids)
    for kind, entity_id in changed:
        (word_ids if kind == "word" else topic_ids).add(entity_id)
    if len(word_ids) + len(topic_ids) > MAX_CHANGED_ROWS:
        raise _reseed()

    return {"cursor": current.model_dump(), **_serialize_changes(db, word_ids, topic_ids)}


def _paged_changes(
    db: Session, payload: CatalogChangeRequest, known: CheckpointCursor, current: CheckpointCursor,
) -> dict:
    known_revision = int(known.revision)
    current_revision = int(current.revision)
    if known.checkpoint != _checkpoint(db, known.epoch, known_revision):
        raise _reseed()
    if known.read_through:
        horizon = int(known.read_through.revision)
        if (not known_revision < horizon <= current_revision
                or known.read_through.checkpoint != _checkpoint(db, known.epoch, horizon)):
            raise _reseed()
    word_ids, topic_ids = set(payload.force_word_ids), set(payload.force_topic_ids)
    if len(word_ids) + len(topic_ids) > MAX_FORCED_ROWS_PER_PAGE:
        raise HTTPException(422, f"Send at most {MAX_FORCED_ROWS_PER_PAGE} forced catalog rows per page.")

    params: dict[str, int | str] = {
        "known_revision": known_revision,
        "current_revision": current_revision,
        "scan_limit": PAGED_CHANGE_ROWS + 1,
    }
    lower_bound = "revision > :known_revision"
    if known.after:
        params.update(after_kind=known.after.kind, after_id=known.after.id)
        if not db.scalar(text("""
            SELECT EXISTS (SELECT FROM offline_catalog_changes
                           WHERE (revision, kind, entity_id) = (:known_revision, :after_kind, :after_id))
        """), params):
            raise _reseed()
        lower_bound = "(revision, kind, entity_id) > (:known_revision, :after_kind, :after_id)"
    rows = db.execute(text(f"""
        SELECT revision, kind, entity_id
        FROM offline_catalog_changes
        WHERE {lower_bound} AND revision <= :current_revision
        ORDER BY revision, kind, entity_id
        LIMIT :scan_limit
    """), params).all()
    page = rows[:PAGED_CHANGE_ROWS]
    for _, kind, entity_id in page:
        (word_ids if kind == "word" else topic_ids).add(entity_id)

    has_more = len(rows) > PAGED_CHANGE_ROWS
    if has_more:
        revision, kind, entity_id = page[-1]
        checkpoint = _checkpoint(db, known.epoch, revision)
        if checkpoint is None:
            raise _reseed()
        position = CatalogPosition(kind=kind, id=entity_id) if rows[-1].revision == revision else None
        # Row values reflect the whole read snapshot. A client may already have
        # applied newer values even if their journal entries are on a later page.
        watermark = (
            CatalogWatermark(revision=current.revision, checkpoint=current.checkpoint)
            if revision < current_revision else None
        )
        current = CheckpointCursor(
            version=2, epoch=known.epoch, revision=str(revision), checkpoint=checkpoint, after=position,
            read_through=watermark,
        )
    return {
        "cursor": current.model_dump(exclude_none=True),
        "has_more": has_more,
        **_serialize_changes(db, word_ids, topic_ids),
    }


def _serialize_changes(db: Session, word_ids: set[int], topic_ids: set[int]) -> dict:
    words = (
        db.scalars(with_word_details(select(Word).where(Word.id.in_(word_ids)).order_by(Word.id))).all()
        if word_ids else []
    )
    topics = db.scalars(select(Topic).where(Topic.id.in_(topic_ids)).order_by(Topic.id)).all() if topic_ids else []
    return {
        "version": 1,
        "words": [word_data(word) for word in words],
        "topics": [topic_data(topic) for topic in topics],
        "removed_word_ids": sorted(word_ids - {word.id for word in words}),
        "removed_topic_ids": sorted(topic_ids - {topic.id for topic in topics}),
        "public_config": {"trash_retention_days": settings.trash_retention_days},
    }
