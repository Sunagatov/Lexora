<div align="center">
  <h1>Lexora</h1>
  <p><strong>📚 Collect words in nine languages and practise with a daily mix drawn from your library.</strong></p>
  <p>
    <a href="https://lexora.zuf.uk/">🌐 Open Lexora</a> ·
    <a href="#main-features">✨ Features</a> ·
    <a href="#local-development">🚀 Local setup</a> ·
    <a href="#container-images">📦 Images</a> ·
    <a href="CHANGELOG.md">📋 Changelog</a>
  </p>
  <p>
    <a href="backend/pyproject.toml"><img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-106C70?style=flat-square"></a>
    <a href="frontend/package.json"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-245CA6?style=flat-square"></a>
  </p>
  <p>
    <a href="https://buymeacoffee.com/lucky_1uck">
      <img src="https://img.shields.io/badge/Support_the_project-FFDD00?style=for-the-badge&amp;logo=buymeacoffee&amp;logoColor=black" alt="Support the project" width="260" height="40">
    </a>
  </p>
</div>

## 🗣️ Try a study session

Lexora is a personal library. The hosted app requires owner sign-in. To explore it with your own data, follow the [local setup](#local-development).

1. Choose a language and create a topic such as *At the station*.
2. Save a phrase with its translation and an example. Add it to favourites so you can find it again.
3. Open **Daily Word Mix** to review a set of entries. Use the knowledge filter to find words that still need practice.

## Learn across languages

Keep separate words, topics, favourites and learning progress for **English,
Mandarin Chinese, Spanish, German, Turkish, Tatar, Arabic, French and Portuguese**.
Russian and English translation views show the translations saved in your library.

## Main features

- **Vocabulary library:** search, combine filters and sort by knowledge, CEFR and other word properties.
- **Topics and favourites:** organise words and return to useful phrases quickly.
- **Daily Word Mix:** practise a generated set with configurable study preferences.
- **Pronunciation:** audio controls, IPA and approximate reading hints where available.
- **Word management:** add and edit entries, examples and translations; preview workbook imports and export vocabulary.
- **My Lexora:** language selection, shared preferences, appearance, statistics and library tools.
- **Offline library:** save a library in a production frontend build and sync supported changes after reconnecting.

Lexora is designed around a single owner, rather than a public multi-user learning platform.
Optional AI enrichment requires separately configured provider access; ordinary
vocabulary browsing does not require an AI key.

## Stack

| Layer | Technology |
| --- | --- |
| API | Python 3.12, FastAPI, Pydantic |
| Data | SQLAlchemy 2, PostgreSQL, Alembic |
| UI | React 19, TypeScript, Vite |
| Checks | pytest, Ruff, Vitest, ESLint |

<a name="container-images"></a>

## 📦 Linux AMD64 images

The [v2026.12.15 release](https://github.com/Sunagatov/Lexora/releases/tag/v2026.12.15) includes an `images.lock.json` file with the exact source revision and image digests.

```sh
docker pull ghcr.io/sunagatov/lexora-backend:2026.12.15
docker pull ghcr.io/sunagatov/lexora-frontend:2026.12.15
```

The web client uses its own origin for API requests. Route the API paths to the backend, then follow the [database and migration instructions](backend/README.md). Each installation starts with its own vocabulary data.

**GitHub Packages** · [lexora-backend](https://github.com/users/Sunagatov/packages/container/package/lexora-backend) · [lexora-frontend](https://github.com/users/Sunagatov/packages/container/package/lexora-frontend)

## Local development

The repository includes [local Compose configuration](docker-compose.yml) for
PostgreSQL, the backend and the frontend. Copy the root `.env.example` to `.env`
and configure local authentication/database values before starting that stack.
Its published ports are `5432` for PostgreSQL, `8000` for the API and `5173` for
the frontend. Fresh databases need the Alembic migrations in the backend setup.

For direct development, use Python 3.12 and Node.js 24.15.0 or later in the
24.x line to match CI. The Docker build uses Node.js 26.

- [Backend setup and database migrations](backend/README.md).
- [Frontend setup and offline testing](frontend/README.md).

When running Vite directly, its API proxy defaults to port `8002`; set
`LOCAL_API_PORT=8000` if your local API runs on port `8000`.

## Repository map

| Directory | Contents |
| --- | --- |
| [backend](backend) | API features, migrations and tests |
| [frontend](frontend) | Browser application, styles and tests |
| [docs/ai](docs/ai) | Architecture, invariants and feature-specific development notes |
| [scripts/ai](scripts/ai) | Documentation consistency checks |

## Checks

Run the relevant module's checks from its own directory:

```bash
# backend/
python -m pytest
ruff check .

# frontend/
npm test
npm run lint
npm run build
```

## Contributing

Start with [AGENTS.md](AGENTS.md) and the [request routing guide](docs/ai/request-routing-guide.md)
when using an AI coding assistant. For setup changes, update the relevant module guide alongside the code.
