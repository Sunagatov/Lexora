from __future__ import annotations

from math import ceil

from pydantic import BaseModel, ConfigDict

SCHEMA_VERSION = "lexora.ai-curation.v2"
COMMON_MODEL_CONFIG = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PaginationMeta(BaseModel):
    page: int
    page_size: int
    total_items: int
    total_pages: int
    has_next: bool
    has_prev: bool

    @classmethod
    def build(cls, page: int, page_size: int, total_items: int) -> PaginationMeta:
        total_pages = max(1, ceil(total_items / page_size)) if page_size > 0 else 1
        return cls(
            page=page,
            page_size=page_size,
            total_items=total_items,
            total_pages=total_pages,
            has_next=page < total_pages,
            has_prev=page > 1,
        )
