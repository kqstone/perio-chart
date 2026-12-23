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
