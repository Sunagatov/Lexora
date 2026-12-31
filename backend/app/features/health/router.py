import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.pool import NullPool

from app.shared import db as database
from app.shared.config import settings
from app.shared.logging_utils import database_error_fields

router = APIRouter(tags=["health"])
logger = logging.getLogger(__name__)


@router.get("/health")
def healthcheck() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/health/ready", response_model=None)
def readiness() -> dict[str, str] | JSONResponse:
    # Independent, short-lived connection: an exhausted application pool must
    # not turn a public readiness probe into a 30-second wait. Check the actual
    # vocabulary schema, without reading or returning personal content.
    postgres = database.engine.dialect.name == "postgresql"
    probe = create_engine(
        database.engine.url,
        poolclass=NullPool,
        connect_args={
            "connect_timeout": 3,
            "options": "-c statement_timeout=2000 -c default_transaction_read_only=on",
            "prepare_threshold": None,
        } if postgres else {"timeout": 2},
    )
    try:
        with probe.connect() as connection:
            connection.execute(text("SELECT id FROM words LIMIT 1")).first()
    except SQLAlchemyError as exc:
        logger.warning("readiness_failed", extra={"event": "readiness_failed", **database_error_fields(exc)})
        return JSONResponse(status_code=503, content={"status": "unavailable"})
    finally:
        probe.dispose()
    return {"status": "ok"}


@router.get("/api/config/public")
def public_config() -> dict:
    return {"trash_retention_days": settings.trash_retention_days}
