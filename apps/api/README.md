# perio-chart API

FastAPI + account-kit + PostgreSQL backend. Business tables live in the
`public` schema, account-kit tables in `auth`; each has its own Alembic
chain (`alembic.ini` / `alembic-account.ini`).

Local development (needs a PostgreSQL instance):

```bash
cp ../../example.env .env   # adjust POSTGRES_* / secrets
uv sync
uv run alembic -c alembic-account.ini upgrade head
uv run alembic upgrade head
uv run python -m app.cli bootstrap-admin
uv run uvicorn app.main:app --reload --port 8000
```

Tests need a throwaway database via `TEST_DATABASE_URL`
(`postgresql+asyncpg://user:pass@host:port/dbname`); the database is
dropped and recreated by the test session.
