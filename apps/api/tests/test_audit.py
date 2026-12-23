"""Business audit log: diff, session coalescing, snapshots, isolation."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, text, update

from app.audit import diff_chart_states
from tests.conftest import auth, login


async def _snapshot_reasons(chart_id: str) -> list:
    import uuid as _uuid

    from sqlalchemy import select as _select

    from app.db import async_session_maker as _maker
    from app.models import ChartSnapshot as _Snap

    async with _maker() as db:
        return list(
            (
                await db.execute(
                    _select(_Snap.reason).where(
                        _Snap.chart_id == _uuid.UUID(chart_id)
                    )
                )
            )
            .scalars()
            .all()
        )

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
    # Admins cannot use the workbench; create a normal doctor once.
    admin = auth(await login(client, "admin", ADMIN_PW))
    await client.post(
        "/api/admin/users",
        json={"username": "auditdoc", "email": "auditdoc@example.com",
              "password": "DocPass1!"},
        headers=admin,
    )
    headers = auth(await login(client, "auditdoc", "DocPass1!"))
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
    await client.post(f"/api/patients/{patient['id']}/lock", json={"holder_id": "tab-a"}, headers=headers)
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
        f"/api/patients/{patient['id']}/lock/release", json={"holder_id": "tab-a"}, headers=headers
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

    reasons = await _snapshot_reasons(chart['id'])
    assert "create" in reasons

    res = await client.delete(f"/api/charts/{chart['id']}", headers=headers)
    assert res.status_code == 200
    reasons = await _snapshot_reasons(chart['id'])
    assert "pre_delete" in reasons
    res = await client.get(f"/api/patients/{patient['id']}/audit", headers=headers)
    assert any(e["action"] == "chart.delete" for e in res.json()["items"])


@pytest.mark.asyncio
async def test_takeover_force_overwrite_and_export(client):
    headers, patient, chart = await _make(client, "AUD-3")
    cid = chart["id"]
    await client.post(f"/api/patients/{patient['id']}/lock", json={"holder_id": "tab-a"}, headers=headers)
    # Expire the lease in DB, then another session takes over.
    from app.db import async_session_maker as async_session
    from app.models import PatientEditLock

    async with async_session() as db:
        await db.execute(
            update(PatientEditLock)
            .where(PatientEditLock.patient_id == patient["id"])
            .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
        )
        await db.commit()
    res = await client.post(f"/api/patients/{patient['id']}/lock", json={"holder_id": "tab-b"}, headers=headers)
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
    assert "chart.force_overwrite" in actions
    assert "print" in actions
    res = await client.get(f"/api/patients/{patient['id']}/audit", headers=headers)
    takeover = [e for e in res.json()["items"] if e["action"] == "lock.takeover"]
    assert len(takeover) == 1
    assert takeover[0]["entity_type"] == "lock"
    assert takeover[0]["chart_id"] is None
    reasons = await _snapshot_reasons(cid)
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


@pytest.mark.asyncio
async def test_admin_audit_filters_pagination_and_purge(client, mail_codes):
    headers, patient, chart = await _make(client, "AUD-ADMIN")
    admin_headers = auth(await login(client, "admin", ADMIN_PW))
    # Non-admin is rejected.
    email = "audit-admin-other@example.com"
    await client.post("/api/v1/auth/send-code", json={"email": email, "purpose": "register"})
    code = mail_codes.get((email, "register"))
    res = await client.post(
        "/api/v1/auth/register",
        json={"username": "auditadminother", "email": email,
              "password": "OtherPass1!", "code": code},
    )
    assert res.status_code in (200, 201), res.text
    other = auth(await login(client, "auditadminother", "OtherPass1!"))
    assert (await client.get("/api/admin/audit", headers=other)).status_code == 403
    assert (await client.post("/api/admin/audit/purge", json={}, headers=other)).status_code == 403

    # Admin list: env fields present, action filter works.
    res = await client.get("/api/admin/audit", params={"action": "patient.create"}, headers=admin_headers)
    assert res.status_code == 200, res.text
    items = res.json()["items"]
    assert items and all(e["action"] == "patient.create" for e in items)
    assert all("ip" in e and "owner_id" in e for e in items)
    # Actor filter + cursor pagination walks without repeats.
    seen = []
    cursor = {}
    for _ in range(10):
        res = await client.get(
            "/api/admin/audit", params={"actor": "auditdoc", "limit": 1, **cursor}, headers=admin_headers
        )
        assert res.status_code == 200, res.text
        body = res.json()
        seen.extend(e["id"] for e in body["items"])
        if not body["next_cursor"]:
            break
        cursor = body["next_cursor"]
    assert len(seen) >= 2 and len(seen) == len(set(seen))
    # Risk-only filter returns only risk actions.
    res = await client.get("/api/admin/audit", params={"risk_only": True}, headers=admin_headers)
    assert all(e["action"] in ("lock.takeover", "chart.force_overwrite",
                               "chart.delete", "patient.delete") for e in res.json()["items"])

    # Purge: backdate one normal event past retention (trigger blocks
    # UPDATE, so insert an old row directly), keep a recent one.
    from app.db import async_session_maker as async_session
    from app.models import AuditEvent
    import uuid as _uuid

    old_id = _uuid.uuid4()
    async with async_session() as db:
        db.add(AuditEvent(
            id=old_id, occurred_at=datetime.now(timezone.utc) - timedelta(days=1200),
            owner_id=_uuid.uuid4(), actor_name="admin", entity_type="chart",
            action="chart.update", summary="old",
        ))
        await db.commit()
    res = await client.post("/api/admin/audit/purge", json={}, headers=admin_headers)
    assert res.status_code == 200, res.text
    assert res.json()["purged_events"] >= 1
    res = await client.get("/api/admin/audit", params={"action": "audit.purge"}, headers=admin_headers)
    assert res.status_code == 200 and res.json()["items"], "purge itself is audited"
    # Recent events survive; append-only trigger is back on.
    res = await client.get("/api/admin/audit", params={"action": "patient.create"}, headers=admin_headers)
    assert res.json()["items"]
    async with async_session() as db:
        with pytest.raises(Exception):
            async with db.begin_nested():
                await db.execute(text("DELETE FROM audit_events"))
        await db.rollback()


def test_diff_chart_states_tolerates_legacy_payload_shapes():
    # Phase 8 E2E: imported/legacy chart payloads (scalar values under
    # non-FDI keys, non-list site fields) must not crash audit diffing,
    # which previously 500'd the whole sync push batch.
    before = {
        "chart_date": "2026-12-20",
        "data": {"marker": "v1", "teeth": {"11": {}}, "16": _tooth([5, 4, 3])},
        "bone_loss_percent": None, "smoking": "", "systemic": "",
    }
    after = {
        "chart_date": "2026-12-20",
        "data": {
            "marker": "v2",
            "teeth": {"11": {}},
            "16": _tooth([5, 4, 2]),
            "17": "scalar-tooth",
            "18": {"probing_depth_buccal": "oops", "plaque": "x", "furcation_buccal": 3},
        },
        "bone_loss_percent": None, "smoking": "", "systemic": "",
    }
    changes = diff_chart_states(before, after)
    assert any(c["label"].endswith("PD") for c in changes)
    # Non-dict data payloads diff as empty instead of raising.
    assert diff_chart_states({"data": "x"}, {"data": [1, 2]}) == []
