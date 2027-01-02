"""SQLite schema init + upgrades for the standalone install.

PostgreSQL keeps its two Alembic chains untouched. SQLite cannot run
them (CREATE SCHEMA, plpgsql triggers, sequences), so the standalone
database is built from the same ORM metadata and versioned with a
small explicit step list, mirroring apps/desktop/db/migrations.mjs:

- Fresh database: create_all (account-kit + business), append-only
  triggers, stamp SQLITE_SCHEMA_VERSION.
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

from app.db_compat import patch_sqlite_partial_indexes, sqlite_audit_trigger_ddl

logger = logging.getLogger(__name__)

SQLITE_SCHEMA_VERSION = 6

# version -> list of SQL statements, applied in order on upgrade.
# Version 1 is the initial create_all schema; no statements needed.
# Version 2 is desktop sync (alembic 0009 on PostgreSQL): the new sync
# tables arrive via create_all(checkfirst) in init_sqlite_db, and
# charts.conflict_of_id via _ensure_charts_conflict_column (SQLite has
# no ADD COLUMN IF NOT EXISTS). What remains here:
# - backfill per-owner counters from the legacy global server_seq
#   values: current_seq = the owner's max patients/charts server_seq
#   so new seqs continue past existing rows, and min_available_seq =
#   the same value because no changelog exists for pre-sync writes --
#   a pull cursor below it gets 410 and the client resyncs from a
#   snapshot instead of silently missing the old data. Owners with no
#   rows get no counter; append_changelog creates it on first write.
# - the conflict_of_id partial index (create_all does not add indexes
#   to pre-existing tables).
# - drop the retired global sync_seq_state counter table (a rollback
#   to a v1 build recreates and reseeds it from max(server_seq)).
# All statements are idempotent so a crashed upgrade can rerun.
SQLITE_MIGRATIONS: dict[int, list[str]] = {
    1: [],
    2: [
        """
        INSERT INTO sync_owner_counters
            (owner_id, current_seq, min_available_seq)
        SELECT owner_id, MAX(server_seq), MAX(server_seq) FROM (
            SELECT owner_id, server_seq FROM patients
            UNION ALL
            SELECT owner_id, server_seq FROM charts
        ) GROUP BY owner_id
        ON CONFLICT (owner_id) DO NOTHING
        """,
        "CREATE INDEX IF NOT EXISTS ix_charts_conflict_of_id "
        "ON charts (conflict_of_id) WHERE conflict_of_id IS NOT NULL",
        "DROP TABLE IF EXISTS sync_seq_state",
    ],
    # Version 3 is merged views (alembic 0010 on PostgreSQL): the new
    # merged_views table arrives via create_all(checkfirst); what
    # remains is widening sync_changelog's entity_type CHECK, which
    # SQLite can only do by rebuilding the table. Fresh databases are
    # stamped v3 directly and never run this; the rebuild preserves
    # every changelog row and recreates its indexes.
    3: [
        """
        CREATE TABLE IF NOT EXISTS sync_changelog_v3 (
            owner_id VARCHAR(32) NOT NULL,
            seq BIGINT NOT NULL,
            entity_type VARCHAR(32) NOT NULL,
            entity_id VARCHAR(32) NOT NULL,
            op VARCHAR(16) NOT NULL,
            entity_version INTEGER NOT NULL,
            changed_fields JSONB,
            source_device_id VARCHAR(32),
            actor_user_id VARCHAR(32),
            client_mutation_id VARCHAR(64),
            is_conflict_copy BOOLEAN DEFAULT false NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
            CONSTRAINT pk_sync_changelog PRIMARY KEY (owner_id, seq),
            CONSTRAINT entity_type CHECK (
                entity_type IN ('patient', 'chart', 'merged_view', 'app_setting')
            ),
            CONSTRAINT op CHECK (op IN ('upsert', 'delete'))
        )
        """,
        """
        INSERT INTO sync_changelog_v3 (
            owner_id, seq, entity_type, entity_id, op, entity_version,
            changed_fields, source_device_id, actor_user_id,
            client_mutation_id, is_conflict_copy, created_at
        )
        SELECT
            owner_id, seq, entity_type, entity_id, op, entity_version,
            changed_fields, source_device_id, actor_user_id,
            client_mutation_id, is_conflict_copy, created_at
        FROM sync_changelog
        """,
        "DROP TABLE sync_changelog",
        "ALTER TABLE sync_changelog_v3 RENAME TO sync_changelog",
        "CREATE INDEX IF NOT EXISTS ix_sync_changelog_owner_entity_seq "
        "ON sync_changelog (owner_id, entity_type, entity_id, seq DESC)",
        "CREATE INDEX IF NOT EXISTS ix_sync_changelog_owner_created_at "
        "ON sync_changelog (owner_id, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_sync_changelog_created_at "
        "ON sync_changelog (created_at)",
    ],
    # Version 4 adds DSL extension tables (dsl_extensions, dsl_extension_grants,
    # dsl_extension_consents; alembic 0011 on PostgreSQL). All three tables are
    # purely additive and created by create_all(checkfirst). Decision 5B: no
    # extension_tags column is added to charts.
    4: [],
    # Version 5 adds charts.smoking_cigs_per_day and charts.hba1c
    # (alembic 0012 on PostgreSQL), added idempotently by
    # _ensure_charts_pra_detail_columns.
    5: [],
    # Version 6 adds voice_asr_grants and voice_asr_daily_usage
    # (alembic 0013 on PostgreSQL); purely additive tables created by
    # create_all(checkfirst).
    6: [],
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


async def _ensure_charts_conflict_column(conn) -> None:
    """Add charts.conflict_of_id to a pre-sync (v1) database.

    Runs before create_all on every start: create_all(checkfirst)
    skips existing tables, so it would neither add the column nor its
    index, and a database restored without a version row would be
    stamped current with the column missing. No-op when charts does
    not exist yet (fresh) or already has the column. VARCHAR(32)
    matches UUIDType's SQLite variant.
    """
    columns = {
        row[1]
        for row in (await conn.execute(text("PRAGMA table_info(charts)"))).all()
    }
    if columns and "conflict_of_id" not in columns:
        await conn.execute(
            text("ALTER TABLE charts ADD COLUMN conflict_of_id VARCHAR(32)")
        )
        logger.info("sqlite: added charts.conflict_of_id (desktop sync)")


async def _ensure_charts_pra_detail_columns(conn) -> None:
    """Add charts.smoking_cigs_per_day and charts.hba1c to pre-v5 databases."""
    columns = {
        row[1]
        for row in (await conn.execute(text("PRAGMA table_info(charts)"))).all()
    }
    if not columns:
        return
    if "smoking_cigs_per_day" not in columns:
        await conn.execute(
            text("ALTER TABLE charts ADD COLUMN smoking_cigs_per_day INTEGER")
        )
        logger.info("sqlite: added charts.smoking_cigs_per_day")
    if "hba1c" not in columns:
        await conn.execute(text("ALTER TABLE charts ADD COLUMN hba1c REAL"))
        logger.info("sqlite: added charts.hba1c")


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
        if fresh:
            # Tables without a version row (partial restore): treat as
            # a v1 database so migrations (counter backfill etc.) run
            # instead of stamping it current as-is.
            has_patients = (
                await conn.execute(
                    text(
                        "SELECT 1 FROM sqlite_master "
                        "WHERE type = 'table' AND name = 'patients'"
                    )
                )
            ).scalar_one_or_none()
            if has_patients:
                fresh = False
                stored = 1
                await conn.execute(
                    text(
                        "INSERT INTO perio_schema_version (id, version) "
                        "VALUES (1, 1)"
                    )
                )
        await _ensure_charts_conflict_column(conn)
        await _ensure_charts_pra_detail_columns(conn)
        await conn.run_sync(_create_all)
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
