"""SQLite schema init + upgrades for the standalone install.

PostgreSQL keeps its two Alembic chains untouched. SQLite cannot run
them (CREATE SCHEMA, plpgsql triggers, sequences), so the standalone
database is built from the same ORM metadata and versioned with a
small explicit step list, mirroring apps/desktop/db/migrations.mjs:

- Fresh database: create_all (account-kit + business), counter table,
  append-only triggers, stamp SQLITE_SCHEMA_VERSION.
- Existing database: apply every step in SQLITE_MIGRATIONS whose
  version is newer than the stored one, in order, each in its own
  transaction, then stamp.

Rule for future schema changes: a change that adds/alters a column
must land in three places together — the ORM model, a new Alembic
revision (PostgreSQL) and a new step here (SQLite). Purely additive
new tables are also picked up by create_all(checkfirst) on upgrade,
but still add a step so the version stamp moves.
"""

from __future__ import annotations

import logging
import sqlite3

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db_compat import (
    SQLITE_SEQ_DDL,
    patch_sqlite_partial_indexes,
    sqlite_audit_trigger_ddl,
)

logger = logging.getLogger(__name__)

SQLITE_SCHEMA_VERSION = 1

# version -> list of SQL statements, applied in order on upgrade.
# Version 1 is the initial create_all schema; no statements needed.
SQLITE_MIGRATIONS: dict[int, list[str]] = {
    1: [],
}

_VERSION_TABLE_DDL = (
    "CREATE TABLE IF NOT EXISTS perio_schema_version ("
    "id INTEGER PRIMARY KEY CHECK (id = 1), "
    "version INTEGER NOT NULL)"
)


def _create_all(sync_connection) -> None:
    from account_kit.db import Base as AccountBase

    from app.db import Base
    import app.models  # noqa: F401  (register business tables)

    # Must run before create_all: mirrors postgresql_where predicates
    # into sqlite_where (single-admin index etc.).
    patch_sqlite_partial_indexes(AccountBase.metadata)
    patch_sqlite_partial_indexes(Base.metadata)
    AccountBase.metadata.create_all(bind=sync_connection)
    Base.metadata.create_all(bind=sync_connection)


async def init_sqlite_db(engine: AsyncEngine) -> int:
    """Create or upgrade the SQLite schema. Returns the schema version."""
    if sqlite3.sqlite_version_info < (3, 35, 0):
        raise RuntimeError(
            f"SQLite >= 3.35 required (RETURNING), found {sqlite3.sqlite_version}"
        )
    async with engine.begin() as conn:
        # WAL is persistent in the database file; setting it on every
        # start is a cheap no-op once enabled.
        await conn.execute(text("PRAGMA journal_mode = WAL"))
        await conn.execute(text(_VERSION_TABLE_DDL))
        stored = (
            await conn.execute(
                text("SELECT version FROM perio_schema_version WHERE id = 1")
            )
        ).scalar_one_or_none()
        fresh = stored is None
        await conn.run_sync(_create_all)
        await conn.execute(text(SQLITE_SEQ_DDL))
        # Seed the counter past any existing rows (restored backup or
        # a database created before the counter existed).
        await conn.execute(
            text(
                "INSERT INTO sync_seq_state (id, value) VALUES (1, "
                "COALESCE((SELECT MAX(server_seq) FROM ("
                "SELECT server_seq FROM patients "
                "UNION ALL SELECT server_seq FROM charts)), 0)) "
                "ON CONFLICT (id) DO UPDATE SET value = MAX(value, excluded.value)"
            )
        )
        for stmt in sqlite_audit_trigger_ddl():
            await conn.execute(text(stmt))
        if fresh:
            await conn.execute(
                text(
                    "INSERT INTO perio_schema_version (id, version) VALUES (1, :v)"
                ),
                {"v": SQLITE_SCHEMA_VERSION},
            )
            logger.info("sqlite schema created at version %s", SQLITE_SCHEMA_VERSION)
            return SQLITE_SCHEMA_VERSION

    current = int(stored)
    for version in sorted(SQLITE_MIGRATIONS):
        if version <= current:
            continue
        async with engine.begin() as conn:
            for stmt in SQLITE_MIGRATIONS[version]:
                await conn.execute(text(stmt))
            await conn.execute(
                text("UPDATE perio_schema_version SET version = :v WHERE id = 1"),
                {"v": version},
            )
        logger.info("sqlite schema upgraded %s -> %s", current, version)
        current = version
    if current > SQLITE_SCHEMA_VERSION:
        logger.warning(
            "sqlite schema version %s is newer than this build (%s); "
            "the database was created by a newer release",
            current,
            SQLITE_SCHEMA_VERSION,
        )
    return current
