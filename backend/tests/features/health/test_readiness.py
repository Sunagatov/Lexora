import json
from unittest.mock import MagicMock

from sqlalchemy import create_engine, text
from sqlalchemy.exc import OperationalError

from app.features.health import router


def test_readiness_checks_vocabulary_without_writes(monkeypatch, tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'readiness.sqlite'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE words (id INTEGER PRIMARY KEY)"))
    monkeypatch.setattr(router.database, "engine", engine)
    assert router.readiness() == {"status": "ok"}
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT COUNT(*) FROM words")) == 0
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE words"))
    response = router.readiness()
    assert response.status_code == 503
    assert json.loads(response.body) == {"status": "unavailable"}
    assert router.healthcheck() == {"status": "ok"}
    engine.dispose()


def test_readiness_bounds_postgres_and_hides_database_errors(monkeypatch, caplog):
    probe = MagicMock()
    source = Exception("private")
    source.sqlstate = "private input"
    probe.connect.side_effect = OperationalError("secret-url", {}, source)
    factory = MagicMock(return_value=probe)
    monkeypatch.setattr(router, "create_engine", factory)
    monkeypatch.setattr(router.database, "engine", MagicMock(dialect=MagicMock(name="postgresql")))
    router.database.engine.dialect.name = "postgresql"
    response = router.readiness()
    assert response.status_code == 503
    assert b"private" not in response.body and b"secret-url" not in response.body
    assert "private" not in caplog.text and "secret-url" not in caplog.text
    record = next(r for r in caplog.records if getattr(r, "event", None) == "readiness_failed")
    assert record.reason == "OperationalError" and not hasattr(record, "sqlstate")
    args = factory.call_args.kwargs["connect_args"]
    assert args["connect_timeout"] == 3
    assert "statement_timeout=2000" in args["options"]
    assert "default_transaction_read_only=on" in args["options"]
    probe.dispose.assert_called_once()
