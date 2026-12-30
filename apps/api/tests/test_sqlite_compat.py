"""SQLite-standalone regressions (run with TEST_DB_BACKEND=sqlite).

Each test pins a PostgreSQL-ism that silently breaks on SQLite:
partial unique indexes, the server_seq counter, naive datetimes in
the edit lease, append-only triggers and the memory state backend.
Backend-agnostic tests also run on PostgreSQL.
"""

from __future__ import annotations

import pytest
from sqlalchemy import select, text

from tests.conftest import BACKEND, auth, login

USER_PW = "UserPass1!"
sqlite_only = pytest.mark.skipif(BACKEND != "sqlite", reason="sqlite backend only")


async def _register(client, mail_codes, username, email):
    # Register in intranet mode (no email code): the suite shares one
    # client IP and account-kit caps send-code at 10/hour/IP, which the
    # pre-existing tests nearly exhaust on their own.
    from account_kit.config import get_config

    get_config().register_email_code_required = False
    try:
        res = await client.post(
            "/api/v1/auth/register",
            json={"username": username, "email": email, "password": USER_PW},
        )
    finally:
        get_config().register_email_code_required = True
    assert res.status_code == 200, res.text
    return auth(await login(client, username, USER_PW))


async def test_many_non_admin_users(client, mail_codes):
    """uq_users_single_admin must stay partial: many normal users."""
    for name in ("compat_u1", "compat_u2", "compat_u3"):
        await _register(client, mail_codes, name, f"{name}@example.com")


async def test_record_no_reusable_after_soft_delete(client, mail_codes):
    """The patients unique index only covers live rows."""
    headers = await _register(client, mail_codes, "compat_doc", "compat_doc@example.com")
    res = await client.post(
        "/api/patients", json={"name": "王五", "record_no": "COMPAT-1"}, headers=headers
    )
    assert res.status_code == 201, res.text
    patient_id = res.json()["id"]
    res = await client.delete(f"/api/patients/{patient_id}", headers=headers)
    assert res.status_code in (200, 204), res.text
    res = await client.post(
        "/api/patients", json={"name": "王五", "record_no": "COMPAT-1"}, headers=headers
    )
    assert res.status_code == 201, res.text


async def test_timestamps_carry_timezone(client, mail_codes):
    headers = await _register(client, mail_codes, "compat_tz", "compat_tz@example.com")
    res = await client.post(
        "/api/patients", json={"name": "赵六", "record_no": "COMPAT-TZ"}, headers=headers
    )
    assert res.status_code == 201, res.text
    created = res.json()["created_at"]
    assert created.endswith("+00:00") or created.endswith("Z"), created


@sqlite_only
async def test_sqlite_wal_and_partial_index_sql(client):
    from app.db import async_session_maker

    async with async_session_maker() as db:
        mode = (await db.execute(text("PRAGMA journal_mode"))).scalar_one()
        assert str(mode).lower() == "wal"
        rows = (
            await db.execute(
                text(
                    "SELECT name, sql FROM sqlite_master WHERE type = 'index' "
                    "AND name IN ('uq_users_single_admin', "
                    "'uq_patients_owner_record_no')"
                )
            )
        ).all()
        sql_by_name = {name: (sql or "") for name, sql in rows}
        assert "WHERE" in sql_by_name["uq_users_single_admin"].upper()
        assert "WHERE" in sql_by_name["uq_patients_owner_record_no"].upper()
        version = (
            await db.execute(
                text("SELECT version FROM perio_schema_version WHERE id = 1")
            )
        ).scalar_one()
        assert version >= 1


@sqlite_only
async def test_sqlite_state_backend_is_memory(client):
    from account_kit.config import get_config

    assert get_config().state_backend == "memory"
    assert get_config().use_db_state() is False


@sqlite_only
async def test_sqlite_audit_triggers_exist(client):
    from app.db import async_session_maker

    async with async_session_maker() as db:
        names = {
            row[0]
            for row in (
                await db.execute(
                    text("SELECT name FROM sqlite_master WHERE type = 'trigger'")
                )
            ).all()
        }
    assert "trg_audit_events_append_only_update" in names
    assert "trg_audit_events_append_only_delete" in names
    assert "trg_chart_snapshots_append_only_update" in names
    assert "trg_chart_snapshots_append_only_delete" in names


async def test_edit_lock_lease_roundtrip(client, mail_codes):
    """Acquire/heartbeat/release must not trip on naive datetimes."""
    headers = await _register(client, mail_codes, "compat_lock", "compat_lock@example.com")
    res = await client.post(
        "/api/patients", json={"name": "钱七", "record_no": "COMPAT-LOCK"}, headers=headers
    )
    assert res.status_code == 201, res.text
    patient_id = res.json()["id"]
    res = await client.post(
        f"/api/patients/{patient_id}/lock",
        json={"holder_id": "compat-holder-1"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["locked"] is True
    # Another holder is refused while the lease is live.
    res = await client.post(
        f"/api/patients/{patient_id}/lock",
        json={"holder_id": "compat-holder-2"},
        headers=headers,
    )
    assert res.status_code == 409, res.text
    res = await client.post(
        f"/api/patients/{patient_id}/lock/heartbeat",
        json={"holder_id": "compat-holder-1"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        f"/api/patients/{patient_id}/lock/release",
        json={"holder_id": "compat-holder-1"},
        headers=headers,
    )
    assert res.status_code == 200, res.text


@sqlite_only
async def test_sqlite_v1_to_v2_sync_upgrade(tmp_path):
    """Pre-sync v1 DB: conflict_of_id added, per-owner counters backfilled.

    Legacy server_seq was a global counter, so current_seq and
    min_available_seq both start at the owner's max existing seq: new
    writes continue past it, and a pull cursor below it gets 410
    (snapshot resync) instead of missing pre-sync data. The retired
    sync_seq_state table is dropped; rerunning init is a no-op.
    """
    import uuid

    from sqlalchemy import text as sql_text
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.sqlite_init import SQLITE_SCHEMA_VERSION, init_sqlite_db
    from app.sync_changelog import append_changelog

    owner_a, owner_b = uuid.uuid4(), uuid.uuid4()
    url = f"sqlite+aiosqlite:///{(tmp_path / 'v1.db').as_posix()}"
    engine = create_async_engine(url).execution_options(
        schema_translate_map={"auth": None}
    )
    try:
        async with engine.begin() as conn:
            # Minimal v1 shape: only what the migration reads.
            await conn.execute(
                sql_text(
                    "CREATE TABLE patients (id VARCHAR(32) PRIMARY KEY, "
                    "owner_id VARCHAR(32) NOT NULL, server_seq INTEGER NOT NULL)"
                )
            )
            await conn.execute(
                sql_text(
                    "CREATE TABLE charts (id VARCHAR(32) PRIMARY KEY, "
                    "owner_id VARCHAR(32) NOT NULL, server_seq INTEGER NOT NULL)"
                )
            )
            await conn.execute(
                sql_text(
                    "CREATE TABLE sync_seq_state (id INTEGER PRIMARY KEY, "
                    "value INTEGER NOT NULL)"
                )
            )
            await conn.execute(
                sql_text("INSERT INTO sync_seq_state VALUES (1, 41)")
            )
            await conn.execute(
                sql_text(
                    "CREATE TABLE perio_schema_version (id INTEGER PRIMARY KEY, "
                    "version INTEGER NOT NULL)"
                )
            )
            await conn.execute(
                sql_text("INSERT INTO perio_schema_version VALUES (1, 1)")
            )
            for owner, seqs in ((owner_a, (3, 41)), (owner_b, (7,))):
                for seq in seqs:
                    await conn.execute(
                        sql_text(
                            "INSERT INTO patients VALUES (:id, :owner, :seq)"
                        ),
                        {"id": uuid.uuid4().hex, "owner": owner.hex, "seq": seq},
                    )
            await conn.execute(
                sql_text("INSERT INTO charts VALUES (:id, :owner, 40)"),
                {"id": uuid.uuid4().hex, "owner": owner_a.hex},
            )

        assert await init_sqlite_db(engine) == SQLITE_SCHEMA_VERSION >= 3
        # Idempotent rerun (every service start).
        assert await init_sqlite_db(engine) == SQLITE_SCHEMA_VERSION

        async with engine.connect() as conn:
            version = (
                await conn.execute(
                    sql_text("SELECT version FROM perio_schema_version WHERE id = 1")
                )
            ).scalar_one()
            assert version == SQLITE_SCHEMA_VERSION
            chart_cols = {
                row[1]
                for row in (
                    await conn.execute(sql_text("PRAGMA table_info(charts)"))
                ).all()
            }
            assert "conflict_of_id" in chart_cols
            tables = {
                row[0]
                for row in (
                    await conn.execute(
                        sql_text(
                            "SELECT name FROM sqlite_master WHERE type = 'table'"
                        )
                    )
                ).all()
            }
            assert "sync_seq_state" not in tables
            for name in (
                "oauth_auth_codes",
                "sync_devices",
                "sync_refresh_tokens",
                "sync_owner_counters",
                "sync_changelog",
                "sync_idempotency_keys",
                "user_settings",
            ):
                assert name in tables
            counters = {
                row[0]: (row[1], row[2])
                for row in (
                    await conn.execute(
                        sql_text(
                            "SELECT owner_id, current_seq, min_available_seq "
                            "FROM sync_owner_counters"
                        )
                    )
                ).all()
            }
            assert counters[owner_a.hex] == (41, 41)
            assert counters[owner_b.hex] == (7, 7)

        # Next allocation continues past the legacy global max.
        maker = async_sessionmaker(engine, expire_on_commit=False)
        async with maker() as db:
            seq = await append_changelog(
                db,
                owner_id=owner_a,
                entity_type="patient",
                entity_id=uuid.uuid4(),
                op="upsert",
                entity_version=1,
                changed_fields={"name": "升级后"},
            )
            await db.commit()
            assert seq == 42
    finally:
        await engine.dispose()
