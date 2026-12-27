"""Integration tests for Desktop Sync Phase 3 (preflight, snapshot, pull, push, conflicts)."""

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
from sqlalchemy import select, update

from app.config import settings
from app.db import async_session_maker
from app.models import (
    AuditEvent,
    Chart,
    Patient,
    SyncChangelog,
    SyncOwnerCounter,
    UserSetting,
)
from app.sync_service import SYNC_CONFLICT_NAMESPACE, user_setting_entity_id
from tests.conftest import auth, login

USER_PW = "UserPass1!"
CLIENT_ID = "perio-chart-desktop"
REDIRECT_URI = "http://127.0.0.1:43210/callback"


@pytest.fixture
def sync_on(monkeypatch):
    """Enable SYNC_ENABLED dynamically for one test and restore afterwards."""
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
    assert m is not None, f"hidden input {name!r} not found in HTML"
    return html.unescape(m.group(1))


async def _fresh_client() -> AsyncClient:
    from app.main import app

    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def _create_user(username: str, email: str) -> dict:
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
    return {"id": str(uid), "username": username, "email": email}


async def _bind_device(
    username: str,
    *,
    password: str = USER_PW,
    scope: str = "sync:read sync:write",
    device_name: str = "Device",
) -> tuple[str, str, str]:
    """Complete OAuth/PKCE flow and return (access_token, device_id, web_token)."""
    verifier, challenge = _pkce_pair()
    state = secrets.token_urlsafe(24)
    device_id = str(uuid.uuid4())
    async with await _fresh_client() as c:
        web_token = await login(c, username, password)
        sess_res = await c.post("/api/v1/oauth/session", headers=auth(web_token))
        assert sess_res.status_code == 200, sess_res.text

        auth_res = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": scope,
            },
        )
        assert auth_res.status_code == 200, auth_res.text
        csrf = _extract_hidden(auth_res.text, "csrf_token")

        confirm_res = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": scope,
                "decision": "approve",
            },
            follow_redirects=False,
        )
        assert confirm_res.status_code == 302, confirm_res.text
        code = parse_qs(urlparse(confirm_res.headers["location"]).query)["code"][0]

        tok_res = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": device_id,
                "device_name": device_name,
                "platform": "linux",
                "app_version": "1.0.0",
            },
        )
        assert tok_res.status_code == 200, tok_res.text
        return tok_res.json()["access_token"], device_id, web_token


def _iso(dt: datetime | None = None) -> str:
    return (dt or datetime.now(timezone.utc)).isoformat()


async def _set_updated_at(model, row_id: uuid.UUID, ts: datetime) -> None:
    async with async_session_maker() as db:
        await db.execute(update(model).where(model.id == row_id).values(updated_at=ts))
        await db.commit()


async def _owner_logs(owner_id: uuid.UUID) -> list[SyncChangelog]:
    async with async_session_maker() as db:
        return list(
            (
                await db.scalars(
                    select(SyncChangelog)
                    .where(SyncChangelog.owner_id == owner_id)
                    .order_by(SyncChangelog.seq.asc())
                )
            ).all()
        )


async def test_sync_endpoints_disabled_and_scope(client, monkeypatch):
    monkeypatch.setattr(settings, "SYNC_ENABLED", False)
    for path in ("/api/v1/sync/preflight", "/api/v1/sync/snapshot", "/api/v1/sync/pull?after_seq=0"):
        res = await client.get(path)
        assert res.status_code == 503
        assert res.json()["detail"]["code"] == "SYNC_DISABLED"
    res = await client.post("/api/v1/sync/push", json={"client_sent_at": _iso(), "mutations": []})
    assert res.status_code == 503

    monkeypatch.setattr(settings, "SYNC_ENABLED", True)
    uname = f"sp_scope_{uuid.uuid4().hex[:6]}"
    await _create_user(uname, f"{uname}@example.com")
    ro_tok, _, _ = await _bind_device(uname, scope="sync:read")
    assert (await client.get("/api/v1/sync/preflight", headers=auth(ro_tok))).status_code == 200
    res = await client.post(
        "/api/v1/sync/push",
        headers=auth(ro_tok),
        json={"client_sent_at": _iso(), "mutations": []},
    )
    assert res.status_code == 403
    assert res.json()["detail"]["code"] == "INSUFFICIENT_SCOPE"


async def test_preflight_snapshot_and_pull_handoff(client, sync_on):
    uname = f"sp_snap_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, _, web_tok = await _bind_device(uname, device_name="A")

    # Seed 2 patients, 3 charts (including heavy data), 1 user setting, plus 1 soft-deleted patient.
    pids = []
    for i in range(2):
        r = await client.post(
            "/api/patients",
            headers=auth(web_tok),
            json={"name": f"患者{i}", "record_no": f"SN-{i}"},
        )
        assert r.status_code == 201
        pids.append(r.json()["id"])

    del_r = await client.post(
        "/api/patients",
        headers=auth(web_tok),
        json={"name": "已删", "record_no": "SN-DEL"},
    )
    assert del_r.status_code == 201
    await client.delete(f"/api/patients/{del_r.json()['id']}", headers=auth(web_tok))

    for i in range(3):
        r = await client.post(
            f"/api/patients/{pids[i % 2]}/charts",
            headers=auth(web_tok),
            json={
                "chart_date": f"2026-12-0{i + 1}",
                "data": {"11": {"probing_depth_buccal": [3, 2, 3]}},
                "smoking": "none",
            },
        )
        assert r.status_code == 201

    setting_id = str(user_setting_entity_id(owner_id, "ui.theme"))
    pr = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": setting_id,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"key": "ui.theme", "value": {"dark": True}},
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    assert pr.status_code == 200 and pr.json()["results"][0]["status"] == "applied"

    # Preflight counts & lightweight index (no chart `data`!).
    pf_items = []
    cursor = None
    while True:
        params = {"limit": 2}
        if cursor:
            params["cursor"] = cursor
        res = await client.get("/api/v1/sync/preflight", params=params, headers=auth(tok_a))
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["counts"] == {"patients": 2, "charts": 3, "merged_views": 0, "app_settings": 1}
        pf_items.extend(body["items"])
        if not body["has_more"]:
            break
        cursor = body["next_cursor"]
        assert cursor
    assert len(pf_items) == 6
    for item in pf_items:
        assert "data" not in item
    assert {i["entity_type"] for i in pf_items} == {"patient", "chart", "app_setting"}

    # Snapshot page by page with limit=2 across patient -> chart -> app_setting.
    snap_items = []
    snap_seq = None
    cursor = None
    first_seen_types = []
    while True:
        params = {"limit": 2}
        if snap_seq is not None:
            params["snapshot_seq"] = snap_seq
        if cursor is not None:
            params["cursor"] = cursor
        res = await client.get("/api/v1/sync/snapshot", params=params, headers=auth(tok_a))
        assert res.status_code == 200, res.text
        body = res.json()
        if snap_seq is None:
            snap_seq = body["snapshot_seq"]
        else:
            assert body["snapshot_seq"] == snap_seq
        first_seen_types.append(body["entity_type"])
        snap_items.extend(body["items"])
        if not body["has_more"]:
            break
        cursor = body["next_cursor"]
        assert body["next_entity_type"] is not None

        # Simulate concurrent write during snapshot pagination!
        if len(snap_items) == 2:
            cw = await client.post(
                "/api/patients",
                headers=auth(web_tok),
                json={"name": "并发新患者", "record_no": "SN-CW"},
            )
            assert cw.status_code == 201

    assert first_seen_types[0] == "patient"
    assert "chart" in first_seen_types
    assert first_seen_types[-1] == "app_setting"
    for item in snap_items:
        if item["entity_type"] == "chart":
            assert "data" in item["row"]
            assert "conflict_of_id" in item["row"]
        if item["entity_type"] == "app_setting":
            assert item["row"]["key"] == "ui.theme"
            assert item["row"]["value"] == {"dark": True}

    # Pull from snapshot_seq picks up the concurrent write seamlessly!
    pull = await client.get(
        "/api/v1/sync/pull", params={"after_seq": snap_seq}, headers=auth(tok_a)
    )
    assert pull.status_code == 200, pull.text
    events = pull.json()["events"]
    assert any(
        e["entity_type"] == "patient" and e["changed_fields"].get("record_no") == "SN-CW"
        for e in events
    )

    # Snapshot seq 410 check
    res = await client.get(
        "/api/v1/sync/snapshot",
        params={"snapshot_seq": snap_seq + 9999},
        headers=auth(tok_a),
    )
    assert res.status_code == 410
    assert res.json()["detail"]["code"] == "CURSOR_EXPIRED"


async def test_push_create_pull_diff_idempotency_partial_and_audit(client, sync_on):
    uname = f"sp_push_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, dev_a, _ = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")

    pid = str(uuid.uuid4())
    cid = str(uuid.uuid4())
    mid_p = str(uuid.uuid4())
    mid_c = str(uuid.uuid4())
    mid_bad = str(uuid.uuid4())
    now = datetime.now(timezone.utc)

    # Batch with 2 valid + 1 rejected (partial success).
    res = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": mid_p,
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {
                        "name": " 张三 ",
                        "record_no": " P-100 ",
                        "gender": "male",
                        "id_card": " 11010119900101123x ",
                    },
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": mid_bad,
                    "entity_type": "patient",
                    "entity_id": str(uuid.uuid4()),
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"name": "越权", "record_no": "BAD-1", "owner_id": str(uuid.uuid4())},
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": mid_c,
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {
                        "patient_id": pid,
                        "chart_date": "2026-12-20",
                        "data": {"11": {"mobility": 1}},
                        "bone_loss_percent": 25.5,
                        "smoking": "light",
                        "systemic": "none",
                        "visible_items": ["pd", "bop"],
                    },
                    "client_updated_at": _iso(now),
                },
            ],
        },
    )
    assert res.status_code == 200, res.text
    results = res.json()["results"]
    assert results[0]["status"] == "applied"
    assert results[0]["assigned_seq"] == 1
    assert results[1]["status"] == "rejected"
    assert results[1]["error_code"] == "FIELD_NOT_ALLOWED"
    assert results[2]["status"] == "applied"
    assert results[2]["assigned_seq"] == 2

    # Device B pulls and receives full fields with normalized id_card.
    pull_b = await client.get("/api/v1/sync/pull", params={"after_seq": 0}, headers=auth(tok_b))
    assert pull_b.status_code == 200
    evs = pull_b.json()["events"]
    assert len(evs) == 2
    p_ev = evs[0]
    assert p_ev["entity_id"] == pid
    assert p_ev["changed_fields"]["name"] == "张三"
    assert p_ev["changed_fields"]["record_no"] == "P-100"
    assert p_ev["changed_fields"]["id_card"] == "11010119900101123X"
    c_ev = evs[1]
    assert c_ev["entity_id"] == cid
    assert c_ev["changed_fields"]["patient_id"] == pid
    assert c_ev["changed_fields"]["data"] == {"11": {"mobility": 1}}
    seq_after_create = pull_b.json()["next_seq"]

    # Idempotency replay does not bump seq or create duplicates.
    replay = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": mid_c,
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"patient_id": pid, "chart_date": "2026-12-20"},
                    "client_updated_at": _iso(now),
                }
            ],
        },
    )
    assert replay.status_code == 200
    r0 = replay.json()["results"][0]
    assert r0["status"] == "duplicate"
    assert r0["original_result"]["status"] == "applied"
    assert r0["original_result"]["assigned_seq"] == 2
    assert len(await _owner_logs(owner_id)) == 2

    # Update single column -> pull changed_fields contains ONLY that column + updated_at.
    upd = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"patient_id": pid, "smoking": "heavy"},  # same patient_id ignored
                    "client_updated_at": _iso(now),
                }
            ],
        },
    )
    assert upd.status_code == 200
    assert upd.json()["results"][0]["status"] == "applied"
    pull_b2 = await client.get(
        "/api/v1/sync/pull", params={"after_seq": seq_after_create}, headers=auth(tok_b)
    )
    ev2 = pull_b2.json()["events"][0]
    assert set(ev2["changed_fields"].keys()) == {"smoking", "updated_at"}
    assert ev2["changed_fields"]["smoking"] == "heavy"

    # Audit events carry channel=desktop_sync metadata.
    async with async_session_maker() as db:
        audits = list(
            (await db.scalars(select(AuditEvent).where(AuditEvent.owner_id == owner_id))).all()
        )
    assert len(audits) == 3
    for ev in audits:
        assert ev.event_metadata["channel"] == "desktop_sync"
        assert ev.event_metadata["device_id"] == dev_a


async def test_push_authz_validation_and_limits(client, sync_on):
    u1 = f"sp_u1_{uuid.uuid4().hex[:6]}"
    u2 = f"sp_u2_{uuid.uuid4().hex[:6]}"
    await _create_user(u1, f"{u1}@example.com")
    await _create_user(u2, f"{u2}@example.com")
    tok1, _, _ = await _bind_device(u1)
    tok2, _, _ = await _bind_device(u2)

    p1 = str(uuid.uuid4())
    c1 = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    r = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok1),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": p1,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"name": "甲", "record_no": "AUTH-1"},
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c1,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"patient_id": p1, "chart_date": "2026-12-01"},
                    "client_updated_at": _iso(now),
                },
            ],
        },
    )
    assert all(x["status"] == "applied" for x in r.json()["results"])

    p2 = str(uuid.uuid4())
    # User 2 attempts various forbidden/invalid mutations.
    bad_mutations = [
        # Cross-owner patient upsert -> OWNER_MISMATCH
        (
            "OWNER_MISMATCH",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "patient",
                "entity_id": p1,
                "op": "upsert",
                "base_version": None,
                "patch": {"name": "盗写", "record_no": "STEAL-1"},
                "client_updated_at": _iso(now),
            },
        ),
        # Chart referencing user 1's patient -> PARENT_PATIENT_MISSING
        (
            "PARENT_PATIENT_MISSING",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "chart",
                "entity_id": str(uuid.uuid4()),
                "op": "upsert",
                "base_version": None,
                "patch": {"patient_id": p1, "chart_date": "2026-12-01"},
                "client_updated_at": _iso(now),
            },
        ),
        # System field -> FIELD_NOT_ALLOWED
        (
            "FIELD_NOT_ALLOWED",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "patient",
                "entity_id": p2,
                "op": "upsert",
                "base_version": None,
                "patch": {"name": "乙", "record_no": "OK-2", "version": 99},
                "client_updated_at": _iso(now),
            },
        ),
        # Unknown field -> FIELD_NOT_ALLOWED
        (
            "FIELD_NOT_ALLOWED",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "patient",
                "entity_id": p2,
                "op": "upsert",
                "base_version": None,
                "patch": {"name": "乙", "record_no": "OK-2", "bogus": 1},
                "client_updated_at": _iso(now),
            },
        ),
        # Bad entity_id UUID
        (
            "VALIDATION_ERROR",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "patient",
                "entity_id": "not-a-uuid",
                "op": "upsert",
                "base_version": None,
                "patch": {"name": "乙", "record_no": "OK-2"},
                "client_updated_at": _iso(now),
            },
        ),
        # Bad bone_loss_percent
        (
            "VALIDATION_ERROR",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "chart",
                "entity_id": str(uuid.uuid4()),
                "op": "upsert",
                "base_version": None,
                "patch": {"patient_id": p2, "chart_date": "2026-12-01", "bone_loss_percent": 150},
                "client_updated_at": _iso(now),
            },
        ),
        # Bad visible_items
        (
            "VALIDATION_ERROR",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "chart",
                "entity_id": str(uuid.uuid4()),
                "op": "upsert",
                "base_version": None,
                "patch": {"patient_id": p2, "chart_date": "2026-12-01", "visible_items": ["pd", "xxx"]},
                "client_updated_at": _iso(now),
            },
        ),
        # Bad data type (not dict)
        (
            "VALIDATION_ERROR",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "chart",
                "entity_id": str(uuid.uuid4()),
                "op": "upsert",
                "base_version": None,
                "patch": {"patient_id": p2, "chart_date": "2026-12-01", "data": [1, 2]},
                "client_updated_at": _iso(now),
            },
        ),
        # Bad chart_date
        (
            "VALIDATION_ERROR",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "chart",
                "entity_id": str(uuid.uuid4()),
                "op": "upsert",
                "base_version": None,
                "patch": {"patient_id": p2, "chart_date": "2026-13-45"},
                "client_updated_at": _iso(now),
            },
        ),
        # Empty name after strip
        (
            "VALIDATION_ERROR",
            {
                "mutation_id": str(uuid.uuid4()),
                "entity_type": "patient",
                "entity_id": p2,
                "op": "upsert",
                "base_version": None,
                "patch": {"name": "   ", "record_no": "OK-2"},
                "client_updated_at": _iso(now),
            },
        ),
    ]
    res = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok2),
        json={"client_sent_at": _iso(now), "mutations": [m for _, m in bad_mutations]},
    )
    assert res.status_code == 200
    for (expected_code, _), got in zip(bad_mutations, res.json()["results"]):
        assert got["status"] == "rejected", got
        assert got["error_code"] == expected_code, (expected_code, got)

    # User 2 deleting user 1's patient does not touch user 1's patient.
    del_res = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok2),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": p1,
                    "op": "delete",
                    "base_version": 1,
                    "client_updated_at": _iso(now),
                }
            ],
        },
    )
    assert del_res.status_code == 200
    async with async_session_maker() as db:
        row = await db.get(Patient, uuid.UUID(p1))
        assert row is not None and row.deleted_at is None

    # User 1 base_version > server version rejected; changing chart.patient_id rejected.
    r_v = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok1),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c1,
                    "op": "upsert",
                    "base_version": 99,
                    "patch": {"smoking": "heavy"},
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c1,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"patient_id": str(uuid.uuid4())},
                    "client_updated_at": _iso(now),
                },
            ],
        },
    )
    assert r_v.json()["results"][0]["error_code"] == "VALIDATION_ERROR"
    assert r_v.json()["results"][1]["error_code"] == "IMMUTABLE_FIELD"

    # Batch > 50 -> 413
    too_many = [
        {
            "mutation_id": str(uuid.uuid4()),
            "entity_type": "patient",
            "entity_id": str(uuid.uuid4()),
            "op": "upsert",
            "base_version": None,
            "patch": {"name": "X", "record_no": f"M-{i}"},
            "client_updated_at": _iso(now),
        }
        for i in range(51)
    ]
    res_51 = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok1),
        json={"client_sent_at": _iso(now), "mutations": too_many},
    )
    assert res_51.status_code == 413

    # Body > 512 KiB -> 413
    big_data = {"pad": "x" * (520 * 1024)}
    res_big = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok1),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c1,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"data": big_data},
                    "client_updated_at": _iso(now),
                }
            ],
        },
    )
    assert res_big.status_code == 413


async def test_chart_bidirectional_conflicts_and_clock_skew(client, sync_on):
    uname = f"sp_cc_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, dev_a, _ = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")

    pid = str(uuid.uuid4())
    cid = str(uuid.uuid4())
    t0 = datetime.now(timezone.utc) - timedelta(minutes=10)
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(t0),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"name": "冲突甲", "record_no": "CC-1"},
                    "client_updated_at": _iso(t0),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"patient_id": pid, "chart_date": "2026-12-01", "smoking": "none"},
                    "client_updated_at": _iso(t0),
                },
            ],
        },
    )
    # Device B updates chart at t0 + 5m -> version becomes 2.
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "light"},
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    t_srv = datetime.now(timezone.utc) - timedelta(minutes=2)
    await _set_updated_at(Chart, uuid.UUID(cid), t_srv)

    # 1. Server newer: Device A clock is +2h fast, real edit time is t_srv - 60s (older than server!).
    mid1 = str(uuid.uuid4())
    real_now = datetime.now(timezone.utc)
    r1 = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(real_now + timedelta(hours=2)),
            "mutations": [
                {
                    "mutation_id": mid1,
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "heavy"},
                    "client_updated_at": _iso(t_srv - timedelta(seconds=60) + timedelta(hours=2)),
                }
            ],
        },
    )
    res1 = r1.json()["results"][0]
    assert res1["status"] == "conflict_resolved"
    assert res1["winner"] == "server"
    assert res1["resolution"] == "copy_saved"
    expected_copy1 = str(uuid.uuid5(SYNC_CONFLICT_NAMESPACE, f"{owner_id}:{dev_a}:{mid1}"))
    assert res1["copy_entity_id"] == expected_copy1

    async with async_session_maker() as db:
        orig = await db.get(Chart, uuid.UUID(cid))
        copy1 = await db.get(Chart, uuid.UUID(expected_copy1))
        assert orig.smoking == "light"  # server preserved
        assert copy1.smoking == "heavy"  # client saved as copy
        assert str(copy1.conflict_of_id) == cid
        assert copy1.version == 1

    # Originating device A pulls -> conflict copy MUST NOT be stripped!
    pull_a = await client.get("/api/v1/sync/pull", params={"after_seq": 0}, headers=auth(tok_a))
    copy_evs = [e for e in pull_a.json()["events"] if e["entity_id"] == expected_copy1]
    assert len(copy_evs) == 1
    assert copy_evs[0]["is_conflict_copy"] is True
    assert copy_evs[0]["conflict_of_id"] == cid
    assert copy_evs[0]["self"] is False
    assert copy_evs[0]["changed_fields"]["smoking"] == "heavy"

    # 2. No-op shortcut when patch matches current server row despite stale base_version.
    r_noop = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "light"},
                    "client_updated_at": _iso(t_srv - timedelta(minutes=1)),
                }
            ],
        },
    )
    assert r_noop.json()["results"][0]["status"] == "applied"
    assert r_noop.json()["results"][0]["new_version"] == 2

    # 3. Client newer (also +2h skew, real time t_srv + 60s): old server saved as copy, original updated.
    mid2 = str(uuid.uuid4())
    real_now = datetime.now(timezone.utc)
    r2 = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(real_now + timedelta(hours=2)),
            "mutations": [
                {
                    "mutation_id": mid2,
                    "entity_type": "chart",
                    "entity_id": cid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "none", "systemic": "present"},
                    "client_updated_at": _iso(t_srv + timedelta(seconds=60) + timedelta(hours=2)),
                }
            ],
        },
    )
    res2 = r2.json()["results"][0]
    assert res2["status"] == "conflict_resolved"
    assert res2["winner"] == "client"
    assert res2["resolution"] == "copy_saved"
    assert res2["new_version"] == 3
    copy2_id = res2["copy_entity_id"]
    async with async_session_maker() as db:
        orig = await db.get(Chart, uuid.UUID(cid))
        copy2 = await db.get(Chart, uuid.UUID(copy2_id))
        assert orig.smoking == "none" and orig.systemic == "present"
        assert copy2.smoking == "light"
        assert str(copy2.conflict_of_id) == cid


async def test_chart_edit_vs_delete_both_directions(client, sync_on):
    uname = f"sp_evd_{uuid.uuid4().hex[:6]}"
    await _create_user(uname, f"{uname}@example.com")
    tok_a, _, _ = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")

    pid = str(uuid.uuid4())
    c_del_wins = str(uuid.uuid4())
    c_edit_wins = str(uuid.uuid4())
    c_del_client_new = str(uuid.uuid4())
    c_del_server_new = str(uuid.uuid4())
    now = datetime.now(timezone.utc)

    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"name": "删编患者", "record_no": "EVD-1"},
                    "client_updated_at": _iso(now),
                },
                *[
                    {
                        "mutation_id": str(uuid.uuid4()),
                        "entity_type": "chart",
                        "entity_id": cid,
                        "op": "upsert",
                        "base_version": None,
                        "patch": {"patient_id": pid, "chart_date": "2026-12-01", "smoking": "none"},
                        "client_updated_at": _iso(now),
                    }
                    for cid in (c_del_wins, c_edit_wins, c_del_client_new, c_del_server_new)
                ],
            ],
        },
    )

    # Device B deletes c_del_wins and c_edit_wins, edits c_del_client_new and c_del_server_new.
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_del_wins,
                    "op": "delete",
                    "base_version": 1,
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_edit_wins,
                    "op": "delete",
                    "base_version": 1,
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_del_client_new,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "light"},
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_del_server_new,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "heavy"},
                    "client_updated_at": _iso(now),
                },
            ],
        },
    )
    t_mid = datetime.now(timezone.utc) - timedelta(minutes=2)
    for cid in (c_del_wins, c_edit_wins, c_del_client_new, c_del_server_new):
        await _set_updated_at(Chart, uuid.UUID(cid), t_mid)

    # Device A pushes conflicting ops.
    res = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(datetime.now(timezone.utc)),
            "mutations": [
                # Older edit vs newer server delete -> kept deleted + copy saved
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_del_wins,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "heavy"},
                    "client_updated_at": _iso(t_mid - timedelta(seconds=60)),
                },
                # Newer edit vs older server delete -> restored
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_edit_wins,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"smoking": "light"},
                    "client_updated_at": _iso(t_mid + timedelta(seconds=60)),
                },
                # Newer client delete vs older server edit -> original deleted + server edit copy saved
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_del_client_new,
                    "op": "delete",
                    "base_version": 1,
                    "client_updated_at": _iso(t_mid + timedelta(seconds=60)),
                },
                # Older client delete vs newer server edit -> kept alive
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": c_del_server_new,
                    "op": "delete",
                    "base_version": 1,
                    "client_updated_at": _iso(t_mid - timedelta(seconds=60)),
                },
            ],
        },
    )
    r0, r1, r2, r3 = res.json()["results"]
    assert r0["winner"] == "delete" and r0["resolution"] == "copy_saved"
    assert r1["winner"] == "edit" and r1["resolution"] == "restored_from_delete"
    assert r2["winner"] == "delete" and r2["resolution"] == "copy_saved"
    assert r3["winner"] == "edit" and r3["resolution"] == "restored_from_delete"

    async with async_session_maker() as db:
        assert (await db.get(Chart, uuid.UUID(c_del_wins))).deleted_at is not None
        assert (await db.get(Chart, uuid.UUID(r0["copy_entity_id"]))).smoking == "heavy"
        restored = await db.get(Chart, uuid.UUID(c_edit_wins))
        assert restored.deleted_at is None and restored.smoking == "light"
        assert (await db.get(Chart, uuid.UUID(c_del_client_new))).deleted_at is not None
        assert (await db.get(Chart, uuid.UUID(r2["copy_entity_id"]))).smoking == "light"
        kept = await db.get(Chart, uuid.UUID(c_del_server_new))
        assert kept.deleted_at is None and kept.smoking == "heavy"


async def test_patient_field_merge_edit_delete_and_cascade(client, sync_on):
    uname = f"sp_pat_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, _, _ = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")

    pid = str(uuid.uuid4())
    cid1 = str(uuid.uuid4())
    cid2 = str(uuid.uuid4())
    now = datetime.now(timezone.utc)
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"name": "原名", "record_no": "PM-1", "phone": "111"},
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": cid1,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"patient_id": pid, "chart_date": "2026-12-01"},
                    "client_updated_at": _iso(now),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "chart",
                    "entity_id": cid2,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"patient_id": pid, "chart_date": "2026-12-02"},
                    "client_updated_at": _iso(now),
                },
            ],
        },
    )

    # Device B updates ONLY `name` (v2).
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"name": "服务端新名"},
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    t_srv = datetime.now(timezone.utc) - timedelta(minutes=2)
    await _set_updated_at(Patient, uuid.UUID(pid), t_srv)

    # Device A (base_version=1, older timestamp) updates BOTH `name` (same-field conflict -> server wins)
    # and `phone` (different field -> merged!).
    r_merge = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"name": "客户端旧名", "phone": "222"},
                    "client_updated_at": _iso(t_srv - timedelta(seconds=60)),
                }
            ],
        },
    )
    rm = r_merge.json()["results"][0]
    assert rm["status"] == "conflict_resolved"
    assert rm["winner"] == "server"
    assert rm["conflict_fields"] == ["name"]
    assert rm["server_row"]["name"] == "服务端新名"
    assert rm["server_row"]["phone"] == "222"

    # Older delete vs newer edit -> keep patient alive!
    t_srv2 = datetime.now(timezone.utc) - timedelta(minutes=1)
    await _set_updated_at(Patient, uuid.UUID(pid), t_srv2)
    r_del_old = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "delete",
                    "base_version": 1,
                    "client_updated_at": _iso(t_srv2 - timedelta(seconds=60)),
                }
            ],
        },
    )
    assert r_del_old.json()["results"][0]["status"] == "conflict_resolved"
    assert r_del_old.json()["results"][0]["winner"] == "edit"

    # Normal delete (current version 3) cascades soft-delete to both charts + delete changelogs.
    r_del = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "delete",
                    "base_version": 3,
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    assert r_del.json()["results"][0]["status"] == "applied"
    async with async_session_maker() as db:
        assert (await db.get(Patient, uuid.UUID(pid))).deleted_at is not None
        assert (await db.get(Chart, uuid.UUID(cid1))).deleted_at is not None
        assert (await db.get(Chart, uuid.UUID(cid2))).deleted_at is not None
    del_logs = [
        l for l in await _owner_logs(owner_id) if l.op == "delete"
    ]
    assert {(l.entity_type, str(l.entity_id)) for l in del_logs} == {
        ("patient", pid),
        ("chart", cid1),
        ("chart", cid2),
    }

    # Older edit vs newer patient delete -> stays deleted, NO copy.
    t_del = datetime.now(timezone.utc) - timedelta(seconds=30)
    await _set_updated_at(Patient, uuid.UUID(pid), t_del)
    r_ed_old = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": 2,
                    "patch": {"phone": "333"},
                    "client_updated_at": _iso(t_del - timedelta(seconds=60)),
                }
            ],
        },
    )
    assert r_ed_old.json()["results"][0]["winner"] == "delete"
    assert (await client.get("/api/v1/sync/preflight", headers=auth(tok_a))).json()["counts"]["patients"] == 0

    # Newer edit vs older patient delete -> restored.
    r_ed_new = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": pid,
                    "op": "upsert",
                    "base_version": 2,
                    "patch": {"phone": "999"},
                    "client_updated_at": _iso(t_del + timedelta(seconds=20)),
                }
            ],
        },
    )
    assert r_ed_new.json()["results"][0]["winner"] == "edit"
    assert r_ed_new.json()["results"][0]["resolution"] == "restored_from_delete"
    assert r_ed_new.json()["results"][0]["server_row"]["phone"] == "999"


async def test_app_setting_lww_reserved_and_no_audit(client, sync_on):
    uname = f"sp_set_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, _, _ = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")

    key = "ui.tooth_numbering"
    sid = str(user_setting_entity_id(owner_id, key))

    # Reserved key & wrong UUIDv5 rejected.
    bad_res = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": str(user_setting_entity_id(owner_id, "allow_register")),
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"key": "allow_register", "value": False},
                    "client_updated_at": _iso(),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": str(user_setting_entity_id(owner_id, "system.x")),
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"key": "system.x", "value": 1},
                    "client_updated_at": _iso(),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": str(uuid.uuid4()),
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"key": key, "value": "FDI"},
                    "client_updated_at": _iso(),
                },
            ],
        },
    )
    assert bad_res.json()["results"][0]["error_code"] == "RESERVED_SETTING_KEY"
    assert bad_res.json()["results"][1]["error_code"] == "RESERVED_SETTING_KEY"
    assert bad_res.json()["results"][2]["error_code"] == "VALIDATION_ERROR"

    # Create setting -> update on B -> stale older write on A loses -> newer write on A wins.
    r_c = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": sid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"key": key, "value": "FDI"},
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    assert r_c.json()["results"][0]["status"] == "applied"
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": sid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"value": "UNS"},
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    t_srv = datetime.now(timezone.utc) - timedelta(minutes=2)
    await _set_updated_at(UserSetting, uuid.UUID(sid), t_srv)

    r_lose = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": sid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"value": "PALMER"},
                    "client_updated_at": _iso(t_srv - timedelta(seconds=60)),
                }
            ],
        },
    )
    assert r_lose.json()["results"][0]["winner"] == "server"
    assert r_lose.json()["results"][0]["server_row"]["value"] == "UNS"

    r_win = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "app_setting",
                    "entity_id": sid,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"value": "PALMER"},
                    "client_updated_at": _iso(t_srv + timedelta(seconds=60)),
                }
            ],
        },
    )
    assert r_win.json()["results"][0]["winner"] == "client"
    assert r_win.json()["results"][0]["server_row"]["value"] == "PALMER"

    # app_setting writes must NOT create business audit events.
    async with async_session_maker() as db:
        audits = list(
            (await db.scalars(select(AuditEvent).where(AuditEvent.owner_id == owner_id))).all()
        )
    assert audits == []


async def test_pull_self_echo_coalescing_mixed_and_410(client, sync_on):
    uname = f"sp_pull_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, _, _ = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")

    pid = str(uuid.uuid4())
    p_mix = str(uuid.uuid4())
    p_del = str(uuid.uuid4())
    now = datetime.now(timezone.utc)

    # Create 3 patients on A.
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(now),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": eid,
                    "op": "upsert",
                    "base_version": None,
                    "patch": {"name": f"N-{i}", "record_no": f"PL-{i}"},
                    "client_updated_at": _iso(now),
                }
                for i, eid in enumerate((pid, p_mix, p_del))
            ],
        },
    )

    # Self-echo stripping on A.
    pull_a = await client.get("/api/v1/sync/pull", params={"after_seq": 0}, headers=auth(tok_a))
    assert pull_a.status_code == 200
    assert pull_a.json()["next_seq"] == 3
    for ev in pull_a.json()["events"]:
        assert ev["self"] is True
        assert "changed_fields" not in ev

    # Update p_mix: A updates phone, B updates name; update & delete p_del on B.
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_a),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": p_mix,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"phone": "13800000001"},
                    "client_updated_at": _iso(),
                }
            ],
        },
    )
    await client.post(
        "/api/v1/sync/push",
        headers=auth(tok_b),
        json={
            "client_sent_at": _iso(),
            "mutations": [
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": p_mix,
                    "op": "upsert",
                    "base_version": 2,
                    "patch": {"name": "B改名"},
                    "client_updated_at": _iso(),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": p_del,
                    "op": "upsert",
                    "base_version": 1,
                    "patch": {"phone": "999"},
                    "client_updated_at": _iso(),
                },
                {
                    "mutation_id": str(uuid.uuid4()),
                    "entity_type": "patient",
                    "entity_id": p_del,
                    "op": "delete",
                    "base_version": 2,
                    "client_updated_at": _iso(),
                },
            ],
        },
    )

    # A pulls from seq 3: p_mix has BOTH self(phone) and non-self(name) -> MUST keep both!
    # p_del folds upsert+delete to delete. next_seq is raw max seq (7).
    pull_a2 = await client.get("/api/v1/sync/pull", params={"after_seq": 3}, headers=auth(tok_a))
    body = pull_a2.json()
    assert body["next_seq"] == 7
    ev_map = {e["entity_id"]: e for e in body["events"]}
    assert ev_map[p_mix]["self"] is False
    assert ev_map[p_mix]["changed_fields"]["phone"] == "13800000001"
    assert ev_map[p_mix]["changed_fields"]["name"] == "B改名"
    assert ev_map[p_del]["op"] == "delete"
    assert ev_map[p_del]["changed_fields"] is None

    # 410 CURSOR_EXPIRED: after_seq > current_seq
    r_high = await client.get("/api/v1/sync/pull", params={"after_seq": 999}, headers=auth(tok_a))
    assert r_high.status_code == 410
    assert r_high.json()["detail"]["code"] == "CURSOR_EXPIRED"

    # 410 CURSOR_EXPIRED: after_seq < min_available_seq
    async with async_session_maker() as db:
        await db.execute(
            update(SyncOwnerCounter)
            .where(SyncOwnerCounter.owner_id == owner_id)
            .values(min_available_seq=4)
        )
        await db.commit()
    r_low = await client.get("/api/v1/sync/pull", params={"after_seq": 2}, headers=auth(tok_a))
    assert r_low.status_code == 410
    assert r_low.json()["detail"]["code"] == "CURSOR_EXPIRED"
    assert r_low.json()["detail"]["min_available_seq"] == 4


async def test_push_unexpected_mutation_error_isolated(client, sync_on, monkeypatch):
    # Phase 8 E2E: one mutation raising an unexpected error must not 500
    # the whole batch or block its batch-mates on every retry; it returns
    # per-mutation retryable_error and the same mutation_id can succeed
    # later (not recorded as idempotent).
    import app.sync_service as sync_service

    uname = f"sp_iso_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok, _, _ = await _bind_device(uname, device_name="A")
    now = datetime.now(timezone.utc)
    pid1, pid2, cid = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    mid_chart = str(uuid.uuid4())

    orig_apply_chart = sync_service._apply_chart_mutation

    async def boom(*args, **kwargs):
        raise RuntimeError("simulated unexpected failure")

    monkeypatch.setattr(sync_service, "_apply_chart_mutation", boom)
    payload = {
        "client_sent_at": _iso(now),
        "mutations": [
            {
                "mutation_id": str(uuid.uuid4()), "entity_type": "patient",
                "entity_id": pid1, "op": "upsert", "base_version": None,
                "patch": {"name": "甲", "record_no": "ISO-1"},
                "client_updated_at": _iso(now),
            },
            {
                "mutation_id": mid_chart, "entity_type": "chart",
                "entity_id": cid, "op": "upsert", "base_version": None,
                "patch": {"patient_id": pid1, "chart_date": "2026-12-20", "data": {}},
                "client_updated_at": _iso(now),
            },
            {
                "mutation_id": str(uuid.uuid4()), "entity_type": "patient",
                "entity_id": pid2, "op": "upsert", "base_version": None,
                "patch": {"name": "乙", "record_no": "ISO-2"},
                "client_updated_at": _iso(now),
            },
        ],
    }
    res = await client.post("/api/v1/sync/push", headers=auth(tok), json=payload)
    assert res.status_code == 200, res.text
    results = res.json()["results"]
    assert [r["status"] for r in results] == ["applied", "retryable_error", "applied"]
    assert results[1]["error_code"] == "INTERNAL_ERROR"
    async with async_session_maker() as db:
        patients = list(
            (await db.scalars(select(Patient).where(Patient.owner_id == owner_id))).all()
        )
        charts = list(
            (await db.scalars(select(Chart).where(Chart.owner_id == owner_id))).all()
        )
    assert len(patients) == 2
    assert len(charts) == 0

    # Retry of the same mutation_id succeeds once the cause is gone.
    monkeypatch.setattr(sync_service, "_apply_chart_mutation", orig_apply_chart)
    retry = await client.post(
        "/api/v1/sync/push",
        headers=auth(tok),
        json={"client_sent_at": _iso(now), "mutations": [payload["mutations"][1]]},
    )
    assert retry.status_code == 200, retry.text
    assert retry.json()["results"][0]["status"] == "applied"
