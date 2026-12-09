from sqlalchemy.engine import make_url

from app.shared.config import Settings


def test_database_url_builds_expected_psycopg_url() -> None:
    settings = Settings(
        _env_file=None,
        app_password="test-password",
        secret_key="test-secret",
        api_key="test-api-key",
        postgres_db="lexora_db",
        postgres_user="lexora_user",
        postgres_password="lexora_pass",
        postgres_host="db.example.internal",
        postgres_port=5433,
    )

    assert settings.database_url == (
        "postgresql+psycopg://lexora_user:lexora_pass@db.example.internal:5433/lexora_db"
    )


def test_logging_defaults_match_backend_expectations(monkeypatch) -> None:
    for name in ("LOG_LEVEL", "AUDIT_LOG_LEVEL", "LOG_FORMAT"):
        monkeypatch.delenv(name, raising=False)
    settings = Settings(
        _env_file=None,
        app_password="test-password",
        secret_key="test-secret",
        api_key="test-api-key",
    )

    assert settings.log_level == "INFO"
    assert settings.audit_log_level == "INFO"
    assert settings.log_format == "pretty"


def test_database_url_preserves_reserved_characters_in_credentials() -> None:
    settings = Settings(
        _env_file=None,
        app_password="test-password",
        secret_key="test-secret",
        api_key="test-api-key",
        postgres_db="lexora_db",
        postgres_user="owner@example",
        postgres_password="synthetic:@/password?#%",
        postgres_host="db.example.internal",
        postgres_port=5433,
    )

    url = make_url(settings.database_url)

    assert url.username == settings.postgres_user
    assert url.password == settings.postgres_password
    assert url.host == settings.postgres_host
    assert url.database == settings.postgres_db
