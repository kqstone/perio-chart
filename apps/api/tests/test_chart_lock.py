"""Edit lock + optimistic-lock version conflict (real PostgreSQL)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import update

from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"


async def _make_chart(client):
    headers = auth(await login(client, "admin", ADMIN_PW))
    res = await client.post(
        "/api/patients",
        json={"name": "锁测试", "record_no": "", "gender": "", "birth_date": ""},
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


@pytest.mark.asyncio
async def test_edit_lock_acquire_conflict_heartbeat_release(client):
    headers, _patient, chart = await _make_chart(client)
    cid = chart["id"]

    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-a"}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["locked"] is True

    # Same holder renews fine; another session is refused (read-only).
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-a"}, headers=headers
    )
    assert res.status_code == 200
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-b"}, headers=headers
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "CHART_LOCKED"

    # Writes from the non-holder are refused; holder writes pass.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "light", "lock_holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "CHART_LOCKED"
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "light", "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text

    # Heartbeat by non-holder fails; by holder renews.
    res = await client.post(
        f"/api/charts/{cid}/lock/heartbeat",
        json={"holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 409
    res = await client.post(
        f"/api/charts/{cid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200

    # Release lets the other session take over.
    res = await client.post(
        f"/api/charts/{cid}/lock/release", json={"holder_id": "tab-a"}, headers=headers
    )
    assert res.status_code == 200
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-b"}, headers=headers
    )
    assert res.status_code == 200
    await client.post(
        f"/api/charts/{cid}/lock/release", json={"holder_id": "tab-b"}, headers=headers
    )


@pytest.mark.asyncio
async def test_edit_lock_expires(client):
    headers, _patient, chart = await _make_chart(client)
    cid = chart["id"]
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-a"}, headers=headers
    )
    assert res.status_code == 200

    # Force-expire the lease in the DB, then another holder can acquire.
    from app.db import async_session_maker as async_session
    from app.models import ChartEditLock

    async with async_session() as db:
        await db.execute(
            update(ChartEditLock)
            .where(ChartEditLock.chart_id == chart["id"])
            .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
        )
        await db.commit()

    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-b"}, headers=headers
    )
    assert res.status_code == 200, res.text
    await client.post(
        f"/api/charts/{cid}/lock/release", json={"holder_id": "tab-b"}, headers=headers
    )


@pytest.mark.asyncio
async def test_expired_lock_heartbeat_revives_same_holder(client):
    """Background-tab throttling/sleep stalls heartbeats past the TTL; the
    same holder's next heartbeat revives its own expired lease instead of
    being flipped to read-only when nobody else took over."""
    headers, _patient, chart = await _make_chart(client)
    cid = chart["id"]
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-a"}, headers=headers
    )
    assert res.status_code == 200

    from app.db import async_session_maker as async_session
    from app.models import ChartEditLock

    async def force_expire():
        async with async_session() as db:
            await db.execute(
                update(ChartEditLock)
                .where(ChartEditLock.chart_id == chart["id"])
                .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
            )
            await db.commit()

    await force_expire()
    # Same holder heartbeat revives the expired lease.
    res = await client.post(
        f"/api/charts/{cid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["locked"] is True
    # Revived lease is live again: another session is still refused.
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-b"}, headers=headers
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "CHART_LOCKED"

    # Expire again: a different holder's heartbeat does not revive it, but
    # that holder can acquire (takeover); the original holder then loses.
    await force_expire()
    res = await client.post(
        f"/api/charts/{cid}/lock/heartbeat",
        json={"holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 409
    res = await client.post(
        f"/api/charts/{cid}/lock", json={"holder_id": "tab-b"}, headers=headers
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        f"/api/charts/{cid}/lock/heartbeat",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 409
    await client.post(
        f"/api/charts/{cid}/lock/release", json={"holder_id": "tab-b"}, headers=headers
    )


@pytest.mark.asyncio
async def test_version_conflict_and_record_no_conflict(client):
    headers, patient, chart = await _make_chart(client)
    cid = chart["id"]
    version = chart["version"]

    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "heavy", "expected_version": version},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == version + 1

    # Stale expected_version is a 409 carrying the server version.
    res = await client.put(
        f"/api/charts/{cid}",
        json={"smoking": "none", "expected_version": version},
        headers=headers,
    )
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "VERSION_CONFLICT"
    assert detail["version"] == version + 1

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
