"""PostgreSQL / SQLite compatibility helpers.

The Docker deployment runs PostgreSQL; the standalone Windows install
runs SQLite (WAL). Everything dialect-specific lives here so the rest
of the app stays dialect-agnostic:

- ``server_seq`` allocation: PG sequence ``sync_seq`` vs a single-row
  counter table on SQLite (SQLite has no sequences).
- Append-only audit triggers: plpgsql function on PG (alembic 0004)
  vs RAISE(ABORT) triggers on SQLite, plus the purge-time disable.
- Partial unique indexes: ``postgresql_where`` is silently ignored by
  SQLite, which would turn account-kit's single-admin index into a
  plain unique index on ``is_admin`` (second normal user rejected).
  ``patch_sqlite_partial_indexes`` mirrors the predicate into
  ``sqlite_where`` before create_all.
- ``UtcDateTime``: SQLite returns naive datetimes; re-attach UTC so
  comparisons and isoformat() match the PostgreSQL behaviour.
"""

from __future__ import annotations

import uuid as _uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import DateTime, String, text
from sqlalchemy.dialects.postgresql import UUID as _PG_UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.types import TypeDecorator

# --- server_seq ---------------------------------------------------------

# SQLite counter table. Deliberately not part of the ORM metadata: on
# PostgreSQL the sequence is owned by the alembic chain, and a metadata
# table would show up in PG autogenerate diffs.
SQLITE_SEQ_DDL = (
    "CREATE TABLE IF NOT EXISTS sync_seq_state ("
    "id INTEGER PRIMARY KEY CHECK (id = 1), "
    "value INTEGER NOT NULL)"
)

_SQLITE_SEQ_NEXT = text(
    "INSERT INTO sync_seq_state (id, value) VALUES (1, 1) "
    "ON CONFLICT (id) DO UPDATE SET value = value + 1 "
    "RETURNING value"
)
_PG_SEQ_NEXT = text("SELECT nextval('sync_seq')")


def next_server_seq_sync(connection) -> int:
    """Allocate the next server_seq on a sync connection.

    Used as the column default for patients/charts (the execution
    context hands us the connection) so inserts get a value on both
    dialects without a server-side sequence default, which SQLite
    cannot render.
    """
    if connection.dialect.name == "postgresql":
        return int(connection.execute(_PG_SEQ_NEXT).scalar_one())
    return int(connection.execute(_SQLITE_SEQ_NEXT).scalar_one())


def server_seq_default(context) -> int:
    return next_server_seq_sync(context.connection)


async def next_server_seq(db: AsyncSession) -> int:
    """Allocate the next server_seq inside an async session."""
    bind = db.bind
    dialect = bind.dialect.name if bind is not None else ""
    stmt = _PG_SEQ_NEXT if dialect == "postgresql" else _SQLITE_SEQ_NEXT
    return int((await db.execute(stmt)).scalar_one())


# --- append-only audit triggers ----------------------------------------

AUDIT_TABLES = ("audit_events", "chart_snapshots")


def sqlite_audit_trigger_ddl() -> list[str]:
    stmts: list[str] = []
    for table in AUDIT_TABLES:
        for event in ("UPDATE", "DELETE"):
            name = f"trg_{table}_append_only_{event.lower()}"
            stmts.append(
                f"CREATE TRIGGER IF NOT EXISTS {name} "
                f"BEFORE {event} ON {table} "
                f"BEGIN SELECT RAISE(ABORT, 'audit tables are append-only'); END"
            )
    return stmts


def sqlite_audit_trigger_drop_ddl() -> list[str]:
    return [
        f"DROP TRIGGER IF EXISTS trg_{table}_append_only_{event}"
        for table in AUDIT_TABLES
        for event in ("update", "delete")
    ]


async def disable_audit_triggers(db: AsyncSession) -> None:
    """Purge path: lift append-only enforcement inside this transaction."""
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        await db.execute(
            text("ALTER TABLE audit_events DISABLE TRIGGER trg_audit_events_append_only")
        )
        await db.execute(
            text(
                "ALTER TABLE chart_snapshots "
                "DISABLE TRIGGER trg_chart_snapshots_append_only"
            )
        )
    else:
        # SQLite DDL is transactional: dropping here and recreating in
        # enable_audit_triggers (same transaction) rolls back cleanly.
        for stmt in sqlite_audit_trigger_drop_ddl():
            await db.execute(text(stmt))


async def enable_audit_triggers(db: AsyncSession) -> None:
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        await db.execute(
            text("ALTER TABLE audit_events ENABLE TRIGGER trg_audit_events_append_only")
        )
        await db.execute(
            text(
                "ALTER TABLE chart_snapshots "
                "ENABLE TRIGGER trg_chart_snapshots_append_only"
            )
        )
    else:
        for stmt in sqlite_audit_trigger_ddl():
            await db.execute(text(stmt))


# --- partial unique indexes ---------------------------------------------


def patch_sqlite_partial_indexes(metadata) -> int:
    """Mirror postgresql_where into sqlite_where on every index.

    SQLite ignores dialect options for other dialects, so an index
    declared only with postgresql_where becomes a full unique index.
    Mirroring the predicate keeps the semantics identical. Returns the
    number of indexes patched. Idempotent.
    """
    patched = 0
    for table in metadata.tables.values():
        for index in table.indexes:
            pg_where = index.dialect_options["postgresql"].get("where")
            if pg_where is not None and index.dialect_options["sqlite"].get("where") is None:
                index.dialect_options["sqlite"]["where"] = pg_where
                patched += 1
    return patched


# --- UTC datetimes --------------------------------------------------------


def ensure_aware_utc(value: Optional[datetime]) -> Optional[datetime]:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


class UtcDateTime(TypeDecorator):
    """DateTime that always round-trips as UTC-aware.

    Only used as the SQLite variant of DateTime(timezone=True):
    PostgreSQL stores timestamptz natively, SQLite stores a naive
    string. Bind values are normalised to naive UTC, results get
    tzinfo=UTC re-attached.
    """

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is not None and value.tzinfo is not None:
            return value.astimezone(timezone.utc).replace(tzinfo=None)
        return value

    def process_result_value(self, value, dialect):
        return ensure_aware_utc(value)


# Column type for business models: timestamptz on PG, UTC-normalised
# DATETIME on SQLite. DDL on PostgreSQL is unchanged.
TZDateTime = DateTime(timezone=True).with_variant(UtcDateTime(), "sqlite")


# --- UUID -----------------------------------------------------------------


class SqliteUuid(TypeDecorator):
    """UUID stored as 32-char hex on SQLite.

    The PostgreSQL UUID type's bind processor assumes a uuid.UUID
    instance and crashes on str values (which PostgreSQL itself casts
    happily). Accept both, always return uuid.UUID.
    """

    impl = String(32)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, _uuid.UUID):
            return value.hex
        return _uuid.UUID(str(value)).hex

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return _uuid.UUID(str(value))


# Column type for business models: native uuid on PG, hex string on
# SQLite. DDL on PostgreSQL is unchanged.
UUIDType = _PG_UUID(as_uuid=True).with_variant(SqliteUuid(), "sqlite")
