"""Integration tests for Desktop Sync changelog compaction, pruning, and cleanup."""

from __future__ import annotations

import base64
import hashlib
import html
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text, update

from app.config import settings
from app.db import async_session_maker
from app.models import (
    OAuthAuthCode,
    SyncChangelog,
    SyncIdempotencyKey,
    SyncOwnerCounter,
    SyncRefreshToken,
)
from app.sync_changelog import append_changelog
from tests.conftest import BACKEND, auth, login

pg_only = pytest.mark.skipif(
    BACKEND == "sqlite", reason="PostgreSQL-only (advisory locks / generate_series)"
)

ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"
CLIENT_ID = "perio-chart-desktop"
REDIRECT_URI = "http://127.0.0.1:43210/callback"


@pytest.fixture
def sync_on(monkeypatch):
    monkeypatch.setattr(settings, "SYNC_ENABLED", True)
    return settings


def _pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    return verifier, challenge


def _extract_hidden(html_text: str, name: str) -> str:
    m = re.search(rf'name="{re.escape(name)}"\s+value="([^"]*)"', html_text)
    assert m is not None
    return html.unescape(m.group(1))


async def _create_user(username: str, email: str) -> uuid.UUID:
    from account_kit.models import User
    from account_kit.security import hash_password

    uid = uuid.uuid4()
    async with async_session_maker() as db:
        db.add(
            User(
                id=uid,
                username=username,
                email=email,
                hashed_password=hash_password(USER_PW),
                role="user",
                is_active=True,
                approval_status="approved",
                password_set=True,
            )
        )
        await db.commit()
    return uid


async def _bind_device(username: str) -> tuple[str, uuid.UUID]:
    from app.main import app

    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(24)
    device_id = str(uuid.uuid4())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        web_tok = await login(c, username, USER_PW)
        assert (await c.post("/api/v1/oauth/session", headers=auth(web_tok))).status_code == 200
        a = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
            },
        )
        csrf = _extract_hidden(a.text, "csrf_token")
        conf = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "approve",
            },
            follow_redirects=False,
        )
        code = parse_qs(urlparse(conf.headers["location"]).query)["code"][0]
        tok = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": device_id,
                "device_name": "Maint",
                "platform": "linux",
                "app_version": "1.0.0",
            },
        )
        assert tok.status_code == 200
        return tok.json()["access_token"], uuid.UUID(device_id)


async def test_maintenance_auth_gates(client, monkeypatch):
    monkeypatch.setattr(settings, "SYNC_ENABLED", False)
    res = await client.post("/api/v1/admin/sync/maintenance")
    assert res.status_code == 503

    monkeypatch.setattr(settings, "SYNC_ENABLED", True)
    uname = f"sm_auth_{uuid.uuid4().hex[:6]}"
    await _create_user(uname, f"{uname}@example.com")
    user_web = await login(client, uname, USER_PW)
    assert (
        await client.post("/api/v1/admin/sync/maintenance", headers=auth(user_web))
    ).status_code == 403
    sync_tok, _ = await _bind_device(uname)
    assert (
        await client.post("/api/v1/admin/sync/maintenance", headers=auth(sync_tok))
    ).status_code == 401


async def test_compact_dry_run_retention_overflow_and_global_cleanup(client, sync_on, monkeypatch):
    admin_tok = await login(client, "admin", ADMIN_PW)
    uname = f"sm_main_{uuid.uuid4().hex[:6]}"
    owner_id = await _create_user(uname, f"{uname}@example.com")
    sync_tok, device_id = await _bind_device(uname)

    e_upsert = uuid.uuid4()
    e_del = uuid.uuid4()
    e_recent = uuid.uuid4()
    now = datetime.now(timezone.utc)
    old_48h = now - timedelta(hours=48)
    old_20d = now - timedelta(days=20)

    async with async_session_maker() as db:
        # 3 old upserts for e_upsert (one marked is_conflict_copy=True) -> coalesce to 1
        s1 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="chart",
            entity_id=e_upsert,
            op="upsert",
            entity_version=1,
            changed_fields={"smoking": "none", "systemic": "none"},
            is_conflict_copy=True,
        )
        s2 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="chart",
            entity_id=e_upsert,
            op="upsert",
            entity_version=2,
            changed_fields={"smoking": "light"},
        )
        s3 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="chart",
            entity_id=e_upsert,
            op="upsert",
            entity_version=3,
            changed_fields={"bone_loss_percent": 30.0},
        )
        # 2 old rows for e_del (upsert then delete) -> fold to delete
        d1 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="patient",
            entity_id=e_del,
            op="upsert",
            entity_version=1,
            changed_fields={"name": "旧"},
        )
        d2 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="patient",
            entity_id=e_del,
            op="delete",
            entity_version=2,
            changed_fields=None,
        )
        # 2 recent rows for e_recent (< 24h) -> untouched unless force_compact
        r1 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="patient",
            entity_id=e_recent,
            op="upsert",
            entity_version=1,
            changed_fields={"name": "新"},
        )
        r2 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="patient",
            entity_id=e_recent,
            op="upsert",
            entity_version=2,
            changed_fields={"phone": "123"},
        )
        # 1 row aged 20d (for retention test when retention set to 10d)
        e_exp = uuid.uuid4()
        x1 = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="patient",
            entity_id=e_exp,
            op="upsert",
            entity_version=1,
            changed_fields={"name": "过期"},
        )
        await db.execute(
            update(SyncChangelog)
            .where(SyncChangelog.owner_id == owner_id, SyncChangelog.seq.in_([s1, s2, s3, d1, d2]))
            .values(created_at=old_48h)
        )
        await db.execute(
            update(SyncChangelog)
            .where(SyncChangelog.owner_id == owner_id, SyncChangelog.seq == x1)
            .values(created_at=old_20d)
        )

        # Global cleanup fixtures.
        db.add(
            SyncIdempotencyKey(
                owner_id=owner_id,
                device_id=device_id,
                mutation_id="expired-mid",
                result_json={"status": "applied"},
                created_at=old_20d,
                expires_at=now - timedelta(days=1),
            )
        )
        db.add(
            OAuthAuthCode(
                code_hash=hashlib.sha256(b"expired-code").hexdigest(),
                user_id=owner_id,
                client_id=CLIENT_ID,
                redirect_uri=REDIRECT_URI,
                scope="sync:read",
                code_challenge="a" * 43,
                code_challenge_method="S256",
                expires_at=now - timedelta(minutes=5),
            )
        )
        await db.execute(
            update(SyncRefreshToken)
            .where(SyncRefreshToken.owner_id == owner_id)
            .values(
                grace_response_enc="dummy-enc",
                grace_expires_at=now - timedelta(seconds=5),
            )
        )
        await db.commit()

    # Override retention to 10 days via admin settings API.
    set_res = await client.put(
        "/api/admin/settings",
        headers=auth(admin_tok),
        json={"syncChangelogRetentionDays": 10},
    )
    assert set_res.status_code == 200
    assert set_res.json()["syncChangelogRetentionDays"] == 10

    # 1. dry_run=True reports counts without modifying DB.
    dry = await client.post(
        "/api/v1/admin/sync/maintenance",
        headers=auth(admin_tok),
        json={"owner_id": str(owner_id), "dry_run": True, "force_compact": False},
    )
    assert dry.status_code == 200, dry.text
    d_body = dry.json()
    d_owner = d_body["owners"][0]
    assert d_body["dry_run"] is True
    assert d_owner["compacted_rows_removed"] == 3  # s1, s2, d1
    assert d_owner["pruned_expired_rows"] == 1  # x1
    assert d_body["global_cleanup"]["idempotency_keys_deleted"] >= 1
    assert d_body["global_cleanup"]["oauth_auth_codes_deleted"] >= 1
    assert d_body["global_cleanup"]["grace_responses_cleared"] >= 1

    async with async_session_maker() as db:
        rows = list(
            (await db.scalars(select(SyncChangelog).where(SyncChangelog.owner_id == owner_id))).all()
        )
        assert len(rows) == 8  # unchanged!
        ctr = await db.get(SyncOwnerCounter, owner_id)
        assert ctr.min_available_seq == 0

    # 2. Real run (force_compact=False): old rows compacted, x1 pruned, recent rows kept!
    run1 = await client.post(
        "/api/v1/admin/sync/maintenance",
        headers=auth(admin_tok),
        json={"owner_id": str(owner_id), "dry_run": False, "force_compact": False},
    )
    assert run1.status_code == 200, run1.text
    r1_owner = run1.json()["owners"][0]
    assert r1_owner["compacted_rows_removed"] == 3
    assert r1_owner["pruned_expired_rows"] == 1
    assert r1_owner["new_min_available_seq"] == x1

    async with async_session_maker() as db:
        rows = {
            int(r.seq): r
            for r in (
                await db.scalars(select(SyncChangelog).where(SyncChangelog.owner_id == owner_id))
            ).all()
        }
        assert set(rows.keys()) == {s3, d2, r1, r2}
        # Forward merge preserved all keys and is_conflict_copy=True!
        assert rows[s3].changed_fields == {
            "smoking": "light",
            "systemic": "none",
            "bone_loss_percent": 30.0,
        }
        assert rows[s3].is_conflict_copy is True
        assert rows[d2].op == "delete"
        assert await db.get(SyncIdempotencyKey, (owner_id, device_id, "expired-mid")) is None
        assert await db.get(OAuthAuthCode, hashlib.sha256(b"expired-code").hexdigest()) is None
        rts = list(
            (
                await db.scalars(
                    select(SyncRefreshToken).where(SyncRefreshToken.owner_id == owner_id)
                )
            ).all()
        )
        assert all(rt.grace_response_enc is None for rt in rts)

    # Pull with old cursor (< min_available_seq) returns 410 CURSOR_EXPIRED!
    old_pull = await client.get(
        "/api/v1/sync/pull", params={"after_seq": 0}, headers=auth(sync_tok)
    )
    assert old_pull.status_code == 410
    assert old_pull.json()["detail"]["code"] == "CURSOR_EXPIRED"

    # 3. force_compact=True coalesces even recent rows (r1 + r2 -> r2).
    run2 = await client.post(
        "/api/v1/admin/sync/maintenance",
        headers=auth(admin_tok),
        json={"owner_id": str(owner_id), "dry_run": False, "force_compact": True},
    )
    assert run2.status_code == 200
    assert run2.json()["owners"][0]["compacted_rows_removed"] == 1
    async with async_session_maker() as db:
        r2_row = await db.get(SyncChangelog, (owner_id, r2))
        assert r2_row.changed_fields == {"name": "新", "phone": "123"}

    # 4. Hard row cap (SYNC_CHANGELOG_MAX_ROWS_PER_OWNER) trims excess oldest rows.
    monkeypatch.setattr(settings, "SYNC_CHANGELOG_MAX_ROWS_PER_OWNER", 1)
    run3 = await client.post(
        "/api/v1/admin/sync/maintenance",
        headers=auth(admin_tok),
        json={"owner_id": str(owner_id), "dry_run": False, "force_compact": False},
    )
    assert run3.status_code == 200
    assert run3.json()["owners"][0]["pruned_overflow_rows"] == 2
    async with async_session_maker() as db:
        left = list(
            (await db.scalars(select(SyncChangelog).where(SyncChangelog.owner_id == owner_id))).all()
        )
        assert len(left) == 1
        assert left[0].seq == r2

    # 5. Advisory lock contention skips the locked owner gracefully.
    # PostgreSQL only: SQLite standalone is single-process and the
    # maintenance lock is a no-op there (see sync_maintenance).
    if BACKEND != "sqlite":
        await _assert_advisory_lock_skips(client, admin_tok, owner_id)
    # Restore default retention days for subsequent tests.
    await client.put(
        "/api/admin/settings",
        headers=auth(admin_tok),
        json={"syncChangelogRetentionDays": 90},
    )


async def _assert_advisory_lock_skips(client, admin_tok, owner_id):
    async with async_session_maker() as lock_db:
        got = (
            await lock_db.execute(
                text("SELECT pg_try_advisory_xact_lock(hashtext(:k))"),
                {"k": f"sync_maint:{owner_id}"},
            )
        ).scalar_one()
        assert got is True
        skipped = await client.post(
            "/api/v1/admin/sync/maintenance",
            headers=auth(admin_tok),
            json={"owner_id": str(owner_id)},
        )
        assert skipped.status_code == 200
        assert skipped.json()["owners"][0]["skipped"] is True
        await lock_db.rollback()


@pg_only
async def test_maintenance_handles_over_32767_seqs(client, sync_on, monkeypatch):
    """Ensure compaction, retention, overflow, and dry_run handle >32767 seq rows."""
    from sqlalchemy import func

    admin_tok = await login(client, "admin", ADMIN_PW)
    uname = f"sm_big_{uuid.uuid4().hex[:6]}"
    owner_id = await _create_user(uname, f"{uname}@example.com")
    e_dup = uuid.uuid4()
    now = datetime.now(timezone.utc)
    old_48h = now - timedelta(hours=48)
    old_200d = now - timedelta(days=200)

    dup_count = 33_005
    expired_count = 33_000
    recent_count = 33_002
    total_count = dup_count + expired_count + recent_count

    async with async_session_maker() as db:
        await db.execute(
            text(
                """
                INSERT INTO sync_changelog (
                    owner_id, seq, entity_type, entity_id, op, entity_version,
                    changed_fields, is_conflict_copy, created_at
                )
                SELECT
                    :owner_id, gs, 'patient', :e_dup, 'upsert', gs::int,
                    jsonb_build_object('name', 'u' || gs::text), false, :ts
                FROM generate_series(1, CAST(:n AS bigint)) AS gs
                """
            ),
            {"owner_id": owner_id, "e_dup": e_dup, "ts": old_48h, "n": dup_count},
        )
        await db.execute(
            text(
                """
                INSERT INTO sync_changelog (
                    owner_id, seq, entity_type, entity_id, op, entity_version,
                    changed_fields, is_conflict_copy, created_at
                )
                SELECT
                    :owner_id, gs, 'patient',
                    md5('exp:' || :owner_str || ':' || gs::text)::uuid,
                    'upsert', 1, '{}'::jsonb, false, :ts
                FROM generate_series(CAST(:start_seq AS bigint), CAST(:end_seq AS bigint)) AS gs
                """
            ),
            {
                "owner_id": owner_id,
                "owner_str": str(owner_id),
                "ts": old_200d,
                "start_seq": dup_count + 1,
                "end_seq": dup_count + expired_count,
            },
        )
        await db.execute(
            text(
                """
                INSERT INTO sync_changelog (
                    owner_id, seq, entity_type, entity_id, op, entity_version,
                    changed_fields, is_conflict_copy, created_at
                )
                SELECT
                    :owner_id, gs, 'patient',
                    md5('rec:' || :owner_str || ':' || gs::text)::uuid,
                    'upsert', 1, '{}'::jsonb, false, :ts
                FROM generate_series(CAST(:start_seq AS bigint), CAST(:end_seq AS bigint)) AS gs
                """
            ),
            {
                "owner_id": owner_id,
                "owner_str": str(owner_id),
                "ts": now,
                "start_seq": dup_count + expired_count + 1,
                "end_seq": total_count,
            },
        )
        db.add(
            SyncOwnerCounter(
                owner_id=owner_id,
                current_seq=total_count,
                min_available_seq=0,
            )
        )
        await db.commit()

    monkeypatch.setattr(settings, "SYNC_CHANGELOG_MAX_ROWS_PER_OWNER", 1)

    dry = await client.post(
        "/api/v1/admin/sync/maintenance",
        headers=auth(admin_tok),
        json={"owner_id": str(owner_id), "dry_run": True, "force_compact": False},
    )
    assert dry.status_code == 200, dry.text
    d_owner = dry.json()["owners"][0]
    assert d_owner["compacted_rows_removed"] == dup_count - 1
    assert d_owner["pruned_expired_rows"] == expired_count
    assert d_owner["pruned_overflow_rows"] == recent_count
    assert d_owner["new_min_available_seq"] == total_count - 1

    async with async_session_maker() as db:
        cnt = int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(SyncChangelog)
                    .where(SyncChangelog.owner_id == owner_id)
                )
            ).scalar_one()
        )
        assert cnt == total_count

    run = await client.post(
        "/api/v1/admin/sync/maintenance",
        headers=auth(admin_tok),
        json={"owner_id": str(owner_id), "dry_run": False, "force_compact": False},
    )
    assert run.status_code == 200, run.text
    r_owner = run.json()["owners"][0]
    assert r_owner["compacted_rows_removed"] == dup_count - 1
    assert r_owner["pruned_expired_rows"] == expired_count
    assert r_owner["pruned_overflow_rows"] == recent_count
    assert r_owner["new_min_available_seq"] == total_count - 1

    async with async_session_maker() as db:
        left = list(
            (await db.scalars(select(SyncChangelog).where(SyncChangelog.owner_id == owner_id))).all()
        )
        assert len(left) == 1
        assert int(left[0].seq) == total_count
        ctr = await db.get(SyncOwnerCounter, owner_id)
        assert ctr.min_available_seq == total_count - 1
