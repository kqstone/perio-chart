"""Business audit log: diff, session coalescing, snapshots, isolation."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, text, update

from app.audit import diff_chart_states
from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"


def _tooth(pd_buccal):
    return {
        "tooth_type": "natural",
        "mobility": None,
        "probing_depth_buccal": pd_buccal,
        "bleeding_buccal": [False, False, False],
        "recession_buccal": [None, None, None],
        "probing_depth_lingual": [None, None, None],
        "bleeding_lingual": [False, False, False],
        "recession_lingual": [None, None, None],
        "furcation_buccal": None,
        "furcation_lingual": None,
        "plaque": [False, False, False, False],
    }


def test_diff_chart_states_labels():
    before = {"chart_date": "2026-12-20", "data": {"16": _tooth([5, 4, 3])},
              "bone_loss_percent": None, "smoking": "", "systemic": ""}
    after = {"chart_date": "2026-12-20", "data": {"16": _tooth([5, 4, 2])},
             "bone_loss_percent": 30, "smoking": "light", "systemic": ""}
    changes = diff_chart_states(before, after)
    labels = [c["label"] for c in changes]
    assert "16牙 颊侧 远中PD" in labels
    pd = next(c for c in changes if c["label"].endswith("PD"))
    assert (pd["old"], pd["new"]) == (3, 2)
    assert "最大骨吸收%" in labels and "吸烟" in labels


async def _make(client, record_no="AUD-1"):
    headers = auth(await login(client, "admin", ADMIN_PW))
    res = await client.post(
        "/api/patients",
        json={"name": "审计测试", "record_no": record_no, "gender": "female", "birth_date": "1990-01-01"},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    patient = res.json()
    res = await client.post(
        f"/api/patients/{patient['id']}/charts",
        json={"chart_date": "2026-12-20", "data": {"16": _tooth([5, 4, 3])}},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    return headers, patient, res.json()


@pytest.mark.asyncio
async def test_session_coalescing_net_diff_and_timeline(client):
    headers, patient, chart = await _make(client)
    cid = chart["id"]
    await client.post(f"/api/charts/{cid}/lock", json={"holder_id": "tab-a"}, headers=headers)
    # Two autosaves in one session: 3 -> 4 -> back to 3 (undo cancels),
    # plus a real change 5 -> 6. Net diff must contain only the latter.
    for pd in ([5, 4, 4], [6, 4, 3]):
        res = await client.put(
            f"/api/charts/{cid}",
            json={"data": {"16": _tooth(pd)}, "lock_holder_id": "tab-a"},
            headers=headers,
        )
        assert res.status_code == 200, res.text
    # Not flushed yet: timeline has create events only.
    res = await client.get(f"/api/charts/{cid}/audit", headers=headers)
    assert res.status_code == 200, res.text
    actions = [e["action"] for e in res.json()["items"]]
    assert "chart.create" in actions and "chart.update" not in actions
    # Release flushes one merged event.
    res = await client.post(
        f"/api/charts/{cid}/lock/release", json={"holder_id": "tab-a"}, headers=headers
    )
    assert res.status_code == 200
    res = await client.get(f"/api/charts/{cid}/audit", headers=headers)
    updates = [e for e in res.json()["items"] if e["action"] == "chart.update"]
    assert len(updates) == 1
    assert len(updates[0]["changes"]) == 1
    assert updates[0]["changes"][0]["label"] == "16牙 颊侧 近中PD"
    assert (updates[0]["changes"][0]["old"], updates[0]["changes"][0]["new"]) == (5, 6)
    # Patient timeline aggregates patient + chart events, summary masked.
    res = await client.get(f"/api/patients/{patient['id']}/audit", headers=headers)
    items = res.json()["items"]
    assert any(e["action"] == "patient.create" for e in items)
    assert all("审计测试" not in e["summary"] for e in items)


@pytest.mark.asyncio
async def test_patient_update_delete_and_snapshots(client):
    headers, patient, chart = await _make(client, "AUD-2")
    res = await client.put(
        f"/api/patients/{patient['id']}",
        json={"name": "审计测试", "record_no": "AUD-2", "gender": "male", "birth_date": "1990-01-01"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    res = await client.get(f"/api/patients/{patient['id']}/audit", headers=headers)
    upd = [e for e in res.json()["items"] if e["action"] == "patient.update"]
    assert len(upd) == 1 and upd[0]["changes"][0]["label"] == "性别"

    from app.db import async_session_maker as async_session

    async with async_session() as db:
        reasons = (
            await db.execute(
                text("SELECT reason FROM chart_snapshots WHERE chart_id = :cid"),
                {"cid": chart["id"]},
            )
        ).scalars().all()
    assert "create" in reasons

    res = await client.delete(f"/api/charts/{chart['id']}", headers=headers)
    assert res.status_code == 200
    async with async_session() as db:
        reasons = (
            await db.execute(
                text("SELECT reason FROM chart_snapshots WHERE chart_id = :cid"),
                {"cid": chart["id"]},
            )
        ).scalars().all()
    assert "pre_delete" in reasons
    res = await client.get(f"/api/patients/{patient['id']}/audit", headers=headers)
    assert any(e["action"] == "chart.delete" for e in res.json()["items"])


@pytest.mark.asyncio
async def test_takeover_force_overwrite_and_export(client):
    headers, patient, chart = await _make(client, "AUD-3")
    cid = chart["id"]
    await client.post(f"/api/charts/{cid}/lock", json={"holder_id": "tab-a"}, headers=headers)
    # Expire the lease in DB, then another session takes over.
    from app.db import async_session_maker as async_session
    from app.models import ChartEditLock

    async with async_session() as db:
        await db.execute(
            update(ChartEditLock)
            .where(ChartEditLock.chart_id == cid)
            .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
        )
        await db.commit()
    res = await client.post(f"/api/charts/{cid}/lock", json={"holder_id": "tab-b"}, headers=headers)
    assert res.status_code == 200, res.text
    # Force overwrite records pre-overwrite snapshot + event.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"data": {"16": _tooth([9, 9, 9])}, "lock_holder_id": "tab-b",
              "force_overwrite": True, "audit_source": "qr_scan"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        f"/api/charts/{cid}/audit-events", json={"action": "print"}, headers=headers
    )
    assert res.status_code == 200, res.text
    res = await client.get(f"/api/charts/{cid}/audit", headers=headers)
    actions = [e["action"] for e in res.json()["items"]]
    assert "lock.takeover" in actions
    assert "chart.force_overwrite" in actions
    assert "print" in actions
    async with async_session() as db:
        reasons = (
            await db.execute(
                text("SELECT reason FROM chart_snapshots WHERE chart_id = :cid"),
                {"cid": cid},
            )
        ).scalars().all()
    assert "pre_overwrite" in reasons


@pytest.mark.asyncio
async def test_owner_isolation_and_append_only(client, mail_codes):
    headers, patient, chart = await _make(client, "AUD-4")
    # Register a second user and confirm they cannot see the timeline.
    email = "audit-other@example.com"
    res = await client.post(
        "/api/v1/auth/send-code", json={"email": email, "purpose": "register"}
    )
    assert res.status_code in (200, 201), res.text
    code = mail_codes.get((email, "register"))
    assert code
    res = await client.post(
        "/api/v1/auth/register",
        json={"username": "auditother", "email": email, "password": "OtherPass1!", "code": code},
    )
    assert res.status_code in (200, 201), res.text
    other = auth(await login(client, "auditother", "OtherPass1!"))
    res = await client.get(f"/api/patients/{patient['id']}/audit", headers=other)
    assert res.status_code == 404
    res = await client.get(f"/api/charts/{chart['id']}/audit", headers=other)
    assert res.status_code == 404
    # Non-admin timeline must not expose ip/user_agent.
    res = await client.post(
        "/api/patients",
        json={"name": "他人", "record_no": "AUD-OTHER", "gender": "", "birth_date": ""},
        headers=other,
    )
    assert res.status_code == 201, res.text
    res = await client.get(f"/api/patients/{res.json()['id']}/audit", headers=other)
    assert res.status_code == 200
    assert all("ip" not in e and "user_agent" not in e for e in res.json()["items"])
    # Append-only trigger rejects UPDATE/DELETE at the DB level.
    from app.db import async_session_maker as async_session

    async with async_session() as db:
        with pytest.raises(Exception):
            async with db.begin_nested():
                await db.execute(text("UPDATE audit_events SET summary = 'x'"))
        await db.rollback()
