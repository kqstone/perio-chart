#!/bin/sh
# Wait for Postgres, run both migration chains (account-kit first, then
# business), seed the first admin if configured, then serve.
set -eu

python -m app.cli wait-db
alembic -c alembic-account.ini upgrade head
alembic -c alembic.ini upgrade head
python -m app.cli bootstrap-admin

exec uvicorn app.main:app --host 0.0.0.0 --port 8000
