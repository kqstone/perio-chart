# perio-chart API

FastAPI + account-kit backend for PerioChart. It serves the patient/chart
business API, account registration and login, the admin console, desktop
sync, and installer downloads. The same codebase runs in two shapes:

- **Docker / server**: PostgreSQL. Business tables live in the `public`
  schema, account-kit tables in `auth`; each has its own Alembic chain
  (`alembic.ini` / `alembic-account.ini`), applied on container start.
- **Standalone** (the Windows all-in-one server, see
  [../windows-server/README.md](../windows-server/README.md)): SQLite in a
  local data directory, same-origin static hosting of the website and
  workbench, a first-run `/setup` wizard, and the admin console. Entry
  point: `python -m app.standalone`.

Project overview: [../../README.md](../../README.md) ·
[../../README.en.md](../../README.en.md).

## What it stores and enforces

- Patients and periodontal charts per user; users only ever see their own
  data. Chart payloads keep the entry semantics of the chart component:
  unrecorded values stay distinct from recorded zeros (including KTW
  `null` vs `0`, and SUP unexamined vs examined-negative).
- Merged exams: `merged_views` stores the merge definition (source charts
  plus conflict choices); the merged chart is derived on read. Deleting a
  referenced source chart is rejected, and merged views sync to the
  desktop as their own entity.
- Roles are mutually exclusive, enforced server-side: an admin account can
  only use the `/admin/` console and cannot log in to the workbench;
  regular users cannot use the console. New registrations may require
  approval (pending accounts are blocked until approved).
- Registration email codes (on by default, needs SMTP; can be turned off
  for intranet deployments), optional SSO relying-party login (local login
  always stays available), and desktop sync over OAuth/PKCE with a
  changelog, when `SYNC_ENABLED` is on.
- Admin backup/restore: database-only backups with checksum metadata
  (never the `.env` secrets), automatic scheduled backups, upload /
  download / verified restore with an automatic pre-restore backup.
- Signed `.pdslx` DSL extension catalog: admin endpoints fetch the
  signed registry (NAS mirror first with GitHub Release fallback),
  verify signatures and compatibility, support install/enable/disable/
  uninstall with consent audit, and retain offline upload and URL
  download. Web/Server extension management is admin-only.
- Audit log and edit locks for charts; installer packages and signed
  registry files from the downloads directory served at `/api/downloads`.

This is a recording and statistics backend; it provides no diagnosis or
treatment functionality.

## Configuration

Settings come from environment variables (or the `.env` file next to the
app; real environment variables win). See the repo root
[`example.env`](../../example.env) for the Docker shape and
[`../windows-server/example.env`](../windows-server/example.env) for the
standalone shape. Variable names (values are deployment secrets — never
commit a filled-in `.env`):

| Group | Variables |
| --- | --- |
| Database | `DATABASE_URL` (wins if set), otherwise `POSTGRES_HOST` / `POSTGRES_PORT` / `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` |
| Secrets | `JWT_SECRET`, `SECRET_KEY` |
| First admin (Docker) | `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` (only used while no admin exists) |
| Registration | `PERIO_ALLOW_REGISTER`, `PERIO_REQUIRE_APPROVAL` (initial defaults; runtime values live in the admin console), `PERIO_REQUIRE_EMAIL_CODE` (env-owned; changing it needs a restart) |
| Mail | `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` / `SMTP_FROM_EMAIL` / `SMTP_TLS` |
| Downloads & backups | `DOWNLOAD_PATH`, `PERIO_BACKUP_DIR`, `PERIO_BACKUP_ALLOWED_DIRS` (comma-separated whitelist for the Docker shape) |
| Public URL / CORS | `PUBLIC_BASE_URL`, `CORS_ORIGINS` |
| SSO (all five to enable) | `SSO_ENABLED`, `SSO_ISSUER`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_REDIRECT_URI` |
| Desktop sync | `SYNC_ENABLED` (master switch), plus optional `SYNC_*` tuning (token lifetimes, changelog retention, push/pull limits — defaults in `app/config.py`) |
| DSL extensions | Optional registry URL override / cache settings in `app/dsl_ext_service.py` (defaults to NAS mirror with GitHub Release fallback) |
| Standalone only | `PERIO_STANDALONE`, `PERIO_DATA_DIR`, `PERIO_HOST`, `PERIO_PORT`, `PERIO_WEB_DIST`, `PERIO_WEBSITE_DIST`, `PERIO_ENV_FILE`, `AUTH_STATE_BACKEND` |

## Local development (PostgreSQL)

Needs a PostgreSQL instance and [uv](https://docs.astral.sh/uv/):

```bash
cp ../../example.env .env   # adjust POSTGRES_* / secrets
uv sync
uv run alembic -c alembic-account.ini upgrade head
uv run alembic upgrade head
uv run python -m app.cli bootstrap-admin
uv run uvicorn app.main:app --reload --port 8000
```

From the repo root, `pnpm dev:api` runs the same uvicorn command. The
frontend dev server (`pnpm dev:web`, port 5174) proxies `/api` to it.

Standalone mode from source (also works off Windows):

```bash
uv run python -m app.standalone --data-dir /tmp/perio-data --port 8080
```

## Tests

Integration tests run against a real database; both Alembic chains are
applied exactly as in production.

```bash
uv run pytest                                  # PostgreSQL via TEST_DATABASE_URL
TEST_DB_BACKEND=sqlite uv run pytest           # throwaway SQLite (standalone shape)
```

`TEST_DATABASE_URL` is a `postgresql+asyncpg://user:pass@host:port/dbname`
URL pointing at a throwaway database — the test session drops and
recreates it, so never point it at real data. The SQLite mode builds a
temporary database through `app.sqlite_init` and needs no server.

Coverage includes the business API, KTW/SUP payload handling, merged
views, admin console and backup/restore, email codes, SSO, and the sync
protocol / changelog / OAuth flow (`tests/test_*.py`).
