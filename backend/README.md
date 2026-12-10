# Lexora Backend

FastAPI backend for Lexora.

## Tech stack

- Python 3.12
- FastAPI
- SQLAlchemy 2
- Alembic
- PostgreSQL
- Pydantic Settings

PostgreSQL username and password settings are encoded as URL components when
building the connection URL. Reserved characters in a credential, including
`@`, `/`, `:` and `%`, remain part of that credential.
- pytest
- ruff

## Local Setup

```bash
python -m venv .venv
source .venv/bin/activate
pip install --require-hashes -r requirements-dev.lock
pip install --no-deps -e .
cp .env.example .env
alembic upgrade head
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Use example env files as templates only. Do not commit real secrets or private environment values.

`requirements.lock` pins production dependencies; `requirements-dev.lock` adds
pytest and ruff. Docker installs the production lock with hash verification.
After updating `pyproject.toml`, regenerate both universal locks with uv:

```bash
uv pip compile pyproject.toml --universal --python-version 3.12 --generate-hashes --no-header --output-file requirements.lock
uv pip compile pyproject.toml --extra dev --universal --python-version 3.12 --generate-hashes --no-header --output-file requirements-dev.lock
```

## Local Checks

`/health` is liveness; `/health/ready` verifies vocabulary storage without
returning content or making writes. Production PostgreSQL readiness bounds
connection establishment to three seconds and statements to two seconds.
HTTP 5xx completion records use ERROR regardless of duration; successful slow
requests retain WARNING and routine successful requests remain DEBUG.

Word edits refresh previously loaded state after acquiring the shared writer
lock, so partial explanation edits and rating history use the latest committed
values. Offline sync takes feature locks before row locks and refreshes locked
objects before conflict comparison. Queue completion shares the generation
lock and revalidates cached queue/item state before recording completion.

Word-page reads join scalar relationships to avoid two database round trips.
Smart Review candidates load only identities, CEFR and topic IDs before choosing
a queue; full content is loaded for selected words. Write/locking paths keep
separate relationship loads so PostgreSQL row-lock semantics are preserved.

```bash
python -m pytest
ruff check .
```

For narrow changes, prefer the directly related pytest file first.

Topic and Trash lifecycle writes share the word writer lock, followed by the
topic language lock where required. Refresh cached entities and relationships
after locking, before checking names, parent availability or word ownership.
The stale-lifecycle regressions exercise independent SQLite/PostgreSQL sessions
and a PostgreSQL purge waiting for an in-flight restore.

## Logging

- Default policy: keep routine successful requests at `DEBUG`, reserve `INFO` for meaningful business or control-plane receipts, use `WARNING` for degraded/recoverable conditions, and `ERROR` for unexpected request failures.
- Event names should be stable `lower_snake_case` values with safe searchable context such as `request_id`, `correlation_id`, `subject`, `topic_id`, `status_code`, or `duration_ms`.
- The app propagates inbound `X-Request-ID` when present, generates one when missing, and returns both `X-Request-ID` and `X-Correlation-ID` in normal responses.
- Never log secrets, tokens, raw auth headers, passwords, or raw request/response bodies.
- Use `LOG_FORMAT=json` for structured container logs when needed; enable `DEBUG` temporarily for diagnosis rather than adding new routine INFO logs.

## AI-Agent Guidance

Read `../AGENTS.md`, `../docs/ai/request-routing-guide.md`, and `AGENTS.md` in this directory. Keep backend docs module-scoped; repo-wide AI context belongs in `../docs/ai/`.
