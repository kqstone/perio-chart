#!/bin/sh
# Supervises the in-container PostgreSQL (127.0.0.1 only) and the Node
# backend. tini is PID 1; this script forwards SIGTERM for a clean
# shutdown of both processes.
# POSTGRES_DB / POSTGRES_USER / POSTGRES_PASSWORD configure the database;
# they only take effect when the data volume is first initialized.
set -eu

POSTGRES_DB="${POSTGRES_DB:-perio}"
POSTGRES_USER="${POSTGRES_USER:-perio}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-}"
export PGPASSWORD="$POSTGRES_PASSWORD"

DATA_DIR=/data
PGDATA=/data/pg
mkdir -p "$PGDATA" /data/backups
chown -R postgres:postgres "$DATA_DIR"
chmod 700 "$PGDATA"

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "[entrypoint] 初始化 PostgreSQL 数据目录..."
  if [ -n "$POSTGRES_PASSWORD" ]; then
    PWFILE="$(mktemp)"
    printf '%s' "$POSTGRES_PASSWORD" > "$PWFILE"
    chmod 600 "$PWFILE"
    chown postgres:postgres "$PWFILE"
    su-exec postgres initdb -D "$PGDATA" -U "$POSTGRES_USER" \
      --auth-host=scram-sha-256 --auth-local=trust \
      --pwfile="$PWFILE" --encoding=UTF8 >/dev/null
    rm -f "$PWFILE"
  else
    su-exec postgres initdb -D "$PGDATA" -U "$POSTGRES_USER" \
      --auth=trust --encoding=UTF8 >/dev/null
  fi
fi

echo "[entrypoint] 启动 PostgreSQL (127.0.0.1:5432)..."
su-exec postgres pg_ctl -D "$PGDATA" -l /data/pg.log \
  -o "-c listen_addresses=127.0.0.1 -p 5432" -w start

i=0
until pg_isready -h 127.0.0.1 -p 5432 -U "$POSTGRES_USER" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then
    echo "[entrypoint] PostgreSQL 启动超时，日志:" >&2
    tail -n 50 /data/pg.log >&2 || true
    exit 1
  fi
  sleep 1
done

if ! psql -h 127.0.0.1 -U "$POSTGRES_USER" -d postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname='$POSTGRES_DB'" | grep -q 1; then
  createdb -h 127.0.0.1 -U "$POSTGRES_USER" "$POSTGRES_DB"
fi

# Backend connection string, unless the operator supplied one explicitly.
if [ -z "${DATABASE_URL:-}" ]; then
  DATABASE_URL="$(node -e '
    const u = encodeURIComponent(process.env.POSTGRES_USER || "perio");
    const p = process.env.POSTGRES_PASSWORD
      ? ":" + encodeURIComponent(process.env.POSTGRES_PASSWORD) : "";
    const d = encodeURIComponent(process.env.POSTGRES_DB || "perio");
    console.log(`postgres://${u}${p}@127.0.0.1:5432/${d}`);
  ')"
  export DATABASE_URL
fi

echo "[entrypoint] 启动后端 (port ${PORT:-8080})..."
node /app/server/index.mjs &
NODE_PID=$!

shutdown() {
  echo "[entrypoint] 收到停止信号，优雅关停..."
  kill -TERM "$NODE_PID" 2>/dev/null || true
  wait "$NODE_PID" 2>/dev/null || true
  su-exec postgres pg_ctl -D "$PGDATA" -m fast -w stop || true
  exit 0
}
trap shutdown TERM INT

# If the backend dies, stop Postgres and exit with its code so the
# container restart policy can take over.
set +e
wait "$NODE_PID"
CODE=$?
set -e
su-exec postgres pg_ctl -D "$PGDATA" -m fast -w stop || true
exit "$CODE"
