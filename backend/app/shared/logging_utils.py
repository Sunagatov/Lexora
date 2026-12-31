from __future__ import annotations

import re

from sqlalchemy.exc import SQLAlchemyError

from app.shared.log_config import configure_logging, log_audit_event
from app.shared.log_context import (
    CORRELATION_ID_HEADER,
    REQUEST_ID_HEADER,
    bind_request_context,
    clear_request_context,
    get_request_context,
    make_request_id,
    reset_request_context,
    sanitize_header_value,
)
from app.shared.log_formatters import JsonFormatter, PrettyFormatter, RequestContextFilter

__all__ = [
    "CORRELATION_ID_HEADER",
    "REQUEST_ID_HEADER",
    "JsonFormatter",
    "PrettyFormatter",
    "RequestContextFilter",
    "bind_request_context",
    "clear_request_context",
    "configure_logging",
    "database_error_fields",
    "get_request_context",
    "log_audit_event",
    "make_request_id",
    "reset_request_context",
    "sanitize_header_value",
]


def database_error_fields(error: SQLAlchemyError) -> dict[str, str]:
    """Driver messages and statements can contain private vocabulary or credentials."""
    fields = {"reason": type(error).__name__}
    code = getattr(getattr(error, "orig", None), "sqlstate", None)
    if isinstance(code, str) and re.fullmatch("[0-9A-Z]{5}", code):
        fields["sqlstate"] = code
    return fields
