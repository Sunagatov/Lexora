from __future__ import annotations

from sqlalchemy.orm import Session

from app.features.languages.catalog import learning_language
from app.features.words.schemas import WorkbookImportResponse, WorkbookImportSheetSummary
from app.features.words.workbook.format import InvalidWorkbookError
from app.features.words.workbook.import_batches import apply_import, preview_import
from app.features.words.workbook.import_source import read_import_source


def import_words_workbook(db: Session, content: bytes) -> WorkbookImportResponse:
    """Programmatic compatibility entrypoint using the same safe planner as the UI.

    Browser imports must use the separate preview/apply endpoints. Explicit local
    callers still get atomic content-only updates, with progress and blanks preserved.
    """
    source = read_import_source(content, language=learning_language(db))
    reviewed = preview_import(db, source, mode="content", minimum_translations=0)
    if reviewed["errors"]:
        raise InvalidWorkbookError("; ".join(item["message"] for item in reviewed["errors"]))
    result = apply_import(db, reviewed["batch_id"], reviewed["plan_hash"])
    sheets = {}
    for entry in reviewed["entries"]:
        for sheet in {location["sheet"] for location in entry["locations"]}:
            summary = sheets.setdefault(sheet, WorkbookImportSheetSummary(
                sheet_name=sheet, topic_name=sheet, created=0, updated=0, skipped=0,
            ))
            if entry["action"] == "create":
                summary.created += 1
            elif entry["action"] == "update":
                summary.updated += 1
            else:
                summary.skipped += 1
    return WorkbookImportResponse(created=result["created"], updated=result["updated"],
                                  skipped=result["unchanged"], sheets=list(sheets.values()))
