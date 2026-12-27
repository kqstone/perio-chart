"""Patient-level edit lock + optimistic-lock version conflicts (real PG).

Opening a patient acquires the lease; while another session holds it,
every patient-internal write (basic info, chart create/update/delete,
patient/batch delete, import overwrite) is refused with PATIENT_LOCKED.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import update

from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"


async def _make_chart(client, record_no="LOCK-1"):
    # Admins cannot use the workbench; create a normal doctor once.
    admin = auth(await login(client, "admin", ADMIN_PW))
    await client.post(
        "/api/admin/users",
        json={"username": "lockdoc", "email": "lockdoc@example.com",
              "password": "DocPass1!"},
        headers=admin,
    )
    headers = auth(await login(client, "lockdoc", "DocPass1!"))
    res = await client.post(
        "/api/patients",
        json={"name": "锁测试", "record_no": record_no, "gender": "", "birth_date": ""},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    patient = res.json()
    res = await client.post(
        f"/api/patients/{patient['id']}/charts",
        json={"chart_date": "2026-12-20", "data": {}},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    return headers, patient, res.json()


async def _acquire(client, headers, patient_id, holder):
    return await client.post(
        f"/api/patients/{patient_id}/lock", json={"holder_id": holder}, headers=headers
    )


async def _release(client, headers, patient_id, holder):
    return await client.post(
        f"/api/patients/{patient_id}/lock/release",
        json={"holder_id": holder},
        headers=headers,
    )


@pytest.mark.asyncio
async def test_patient_lock_acquire_conflict_heartbeat_release(client):
    headers, patient, chart = await _make_chart(client)
    pid, cid = patient["id"], chart["id"]

    res = await _acquire(client, headers, pid, "tab-a")
    assert res.status_code == 200, res.text
    assert res.json()["locked"] is True

    # Same holder renews fine; another session is refused (read-only).
    assert (await _acquire(client, headers, pid, "tab-a")).status_code == 200
    res = await _acquire(client, headers, pid, "tab-b")
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "PATIENT_LOCKED"

    # Every patient-internal write from the non-holder is refused.
    refused = [
        await client.put(
            f"/api/charts/{cid}",
            json={"smoking": "light", "lock_holder_id": "tab-b"},
            headers=headers,
        ),
        await client.post(
            f"/api/patients/{pid}/charts",
            json={"chart_date": "2026-12-21", "data": {}, "lock_holder_id": "tab-b"},
            headers=headers,
        ),
        await client.request(
            "DELETE",
            f"/api/charts/{cid}",
            json={"lock_holder_id": "tab-b"},
            headers=headers,
        ),
        await client.put(
            f"/api/patients/{pid}",
            json={"name": "改名", "lock_holder_id": "tab-b"},
            headers=headers,
        ),
        await client.request(
            "DELETE",
            f"/api/patients/{pid}",
            json={"lock_holder_id": "tab-b"},
            headers=headers,
        ),
        await client.post(
            "/api/patients/batch-delete",
            json={"patient_ids": [pid], "lock_holder_id": "tab-b"},
            headers=headers,
        ),
        await client.post(
            "/api/patients/batch-import",
            json={
                "package": {
                    "format": "perio-chart-patient-export",
                    "schema_version": 1,
                    "patients": [
                        {"record_no": patient["record_no"], "name": "覆盖", "charts": []}
                    ],
                },
                "conflict_strategy": "overwrite",
                "lock_holder_id": "tab-b",
            },
            headers=headers,
        ),
        # No holder id at all is also refused while the lease is live.
        await client.put(
            f"/api/charts/{cid}", json={"smoking": "light"}, headers=headers
        ),
    ]
    for res in refused:
        assert res.status_code == 409, res.text
        assert res.json()["detail"]["code"] == "PATIENT_LOCKED"

    # Holder writes pass: chart save (PRA), chart create, basic info.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "light", "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        f"/api/patients/{pid}/charts",
        json={"chart_date": "2026-12-21", "data": {}, "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    res = await client.put(
        f"/api/patients/{pid}",
        json={"name": "锁测试改", "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text

    # Heartbeat by non-holder fails; by holder renews.
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 409
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200

    # Release lets the other session take over; holder can then delete.
    assert (await _release(client, headers, pid, "tab-a")).status_code == 200
    assert (await _acquire(client, headers, pid, "tab-b")).status_code == 200
    res = await client.request(
        "DELETE", f"/api/patients/{pid}", json={"lock_holder_id": "tab-b"}, headers=headers
    )
    assert res.status_code == 200, res.text
    # Lock row went with the patient: re-acquiring a deleted patient 404s.
    assert (await _acquire(client, headers, pid, "tab-b")).status_code == 404


@pytest.mark.asyncio
async def test_patient_lock_expires_and_takeover_audited(client):
    headers, patient, _chart = await _make_chart(client, "LOCK-2")
    pid = patient["id"]
    assert (await _acquire(client, headers, pid, "tab-a")).status_code == 200

    from app.db import async_session_maker as async_session
    from app.models import PatientEditLock

    async with async_session() as db:
        await db.execute(
            update(PatientEditLock)
            .where(PatientEditLock.patient_id == pid)
            .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
        )
        await db.commit()

    # Expired lease: another holder acquires (takeover, audited).
    res = await _acquire(client, headers, pid, "tab-b")
    assert res.status_code == 200, res.text
    res = await client.get(f"/api/patients/{pid}/audit", headers=headers)
    takeover = [e for e in res.json()["items"] if e["action"] == "lock.takeover"]
    assert len(takeover) == 1
    assert takeover[0]["summary"] == "接管患者编辑"
    assert takeover[0]["chart_id"] is None
    await _release(client, headers, pid, "tab-b")


@pytest.mark.asyncio
async def test_force_takeover_live_lock(client):
    """Read-only session force-takes-over a live lease after confirmation:
    holder transfers, previous holder heartbeat/write are refused, and
    the takeover is audited as forced. Plain acquire still conflicts."""
    headers, patient, chart = await _make_chart(client, "LOCK-FORCE")
    pid, cid = patient["id"], chart["id"]
    assert (await _acquire(client, headers, pid, "tab-a")).status_code == 200

    # Without force the live lease still refuses the other session.
    res = await _acquire(client, headers, pid, "tab-b")
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "PATIENT_LOCKED"

    res = await client.post(
        f"/api/patients/{pid}/lock",
        json={"holder_id": "tab-b", "force": True},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["holder_id"] == "tab-b"
    assert res.json()["took_over"] is True
    assert res.json()["forced"] is True

    # Previous holder: heartbeat and writes now refused.
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 409
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "light", "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "PATIENT_LOCKED"

    # New holder writes and heartbeats fine.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "light", "lock_holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 200

    res = await client.get(f"/api/patients/{pid}/audit", headers=headers)
    takeover = [e for e in res.json()["items"] if e["action"] == "lock.takeover"]
    assert len(takeover) == 1
    await _release(client, headers, pid, "tab-b")


@pytest.mark.asyncio
async def test_expired_lock_heartbeat_revives_same_holder(client):
    """Background-tab throttling/sleep stalls heartbeats past the TTL; the
    same holder's next heartbeat revives its own expired lease instead of
    being flipped to read-only when nobody else took over."""
    headers, patient, _chart = await _make_chart(client, "LOCK-3")
    pid = patient["id"]
    assert (await _acquire(client, headers, pid, "tab-a")).status_code == 200

    from app.db import async_session_maker as async_session
    from app.models import PatientEditLock

    async def force_expire():
        async with async_session() as db:
            await db.execute(
                update(PatientEditLock)
                .where(PatientEditLock.patient_id == pid)
                .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
            )
            await db.commit()

    await force_expire()
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["locked"] is True
    # Revived lease is live again: another session is still refused.
    res = await _acquire(client, headers, pid, "tab-b")
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "PATIENT_LOCKED"

    # Expire again: a different holder's heartbeat does not revive it, but
    # that holder can acquire (takeover); the original holder then loses.
    await force_expire()
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "PATIENT_LOCK_LOST"
    assert (await _acquire(client, headers, pid, "tab-b")).status_code == 200
    res = await client.post(
        f"/api/patients/{pid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 409
    await _release(client, headers, pid, "tab-b")


@pytest.mark.asyncio
async def test_patient_and_chart_version_conflicts(client):
    headers, patient, chart = await _make_chart(client, "LOCK-4")
    pid, cid = patient["id"], chart["id"]
    chart_version = chart["version"]
    patient_version = patient["version"]

    # Chart autosave bumps the chart version but NOT the patient version,
    # so a later basic-info save with the opened version still applies.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "heavy", "expected_version": chart_version},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == chart_version + 1
    res = await client.get(f"/api/patients/{pid}", headers=headers)
    assert res.json()["version"] == patient_version

    # Stale chart expected_version is a 409 carrying the server version.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "none", "expected_version": chart_version},
        headers=headers,
    )
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "VERSION_CONFLICT"
    assert detail["version"] == chart_version + 1

    # Basic-info optimistic lock: matching version applies and bumps,
    # stale version conflicts with the server version attached.
    res = await client.put(
        f"/api/patients/{pid}",
        json={"name": "锁测试改", "expected_version": patient_version},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == patient_version + 1
    res = await client.put(
        f"/api/patients/{pid}",
        json={"name": "再改", "expected_version": patient_version},
        headers=headers,
    )
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "VERSION_CONFLICT"
    assert detail["version"] == patient_version + 1

    # Duplicate record_no is a structured 409 for the modal inline error.
    res = await client.post(
        "/api/patients",
        json={
            "name": "重复号",
            "record_no": patient["record_no"],
            "gender": "",
            "birth_date": "",
        },
        headers=headers,
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "RECORD_NO_TAKEN"
