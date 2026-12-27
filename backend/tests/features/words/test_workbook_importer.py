from io import BytesIO
from unittest.mock import MagicMock

from openpyxl import Workbook

from app.features.words.workbook import importer as workbook_importer


def test_import_words_workbook_prefers_meta_topic_id(monkeypatch) -> None:
    db = MagicMock()

    workbook = Workbook()
    ws = workbook.active
    ws.title = "Travel"
    ws.append(["Knowledge", "Word", "Russian translations"])
    ws.append([1, "ticket", "билет"])
    meta = workbook.create_sheet("__lexora_meta")
    meta.append(["sheet_name", "topic_id", "topic_name", "exported_at"])
    meta.append(["Travel", 77, "Renamed Topic", "2026-01-01T12:00:00+00:00"])

    buffer = BytesIO()
    workbook.save(buffer)

    seen = []
    monkeypatch.setattr(workbook_importer, "preview_import", lambda db_arg, source, **options: seen.append(source) or {
        "batch_id": "local", "plan_hash": "hash", "errors": [], "entries": [],
    })
    monkeypatch.setattr(workbook_importer, "apply_import", lambda *_: {"created": 0, "updated": 0, "unchanged": 0})

    result = workbook_importer.import_words_workbook(db, buffer.getvalue())

    assert result.created == 0
    assert seen[0]["rows"][0]["topic_refs"] == ["id:77"]
