from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.schemas import ChartCreatePayload, ChartUpdatePayload
from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"


def _tooth(pd_b=None, gm_b=None):
    return {
        "tooth_type": "natural",
        "mobility": 0,
        "probing_depth_buccal": pd_b or [3, 2, 3],
        "bleeding_buccal": [False, False, False],
        "recession_buccal": gm_b or [0, 0, 0],
        "probing_depth_lingual": [3, 2, 3],
        "bleeding_lingual": [False, False, False],
        "recession_lingual": [0, 0, 0],
        "furcation_buccal": [4],
        "furcation_lingual": [0, 2],
        "plaque": [False, False, False, False],
        "keratinized_tissue_width": 3,
    }


def test_accepts_unified_bounds():
    p = ChartCreatePayload(
        data={
            "16": _tooth(pd_b=[0, 10, 19], gm_b=[-19, 0, 19]),
        }
    )
    assert p.data["16"]["probing_depth_buccal"] == [0, 10, 19]
    assert p.data["16"]["recession_buccal"] == [-19, 0, 19]
    assert p.data["16"]["furcation_buccal"] == [4]


@pytest.mark.parametrize(
    "tooth_patch",
    [
        {"tooth_type": "alien"},
        {"probing_depth_buccal": [-1, 2, 3]},
        {"probing_depth_buccal": [20, 2, 3]},
        {"probing_depth_lingual": [2, 3]},
        {"probing_depth_buccal": [True, 2, 3]},
        {"recession_buccal": [-20, 0, 0]},
        {"recession_buccal": [20, 0, 0]},
        {"recession_lingual": [0, 0, 1.5]},
        {"mobility": 4},
        {"mobility": -1},
        {"mobility": False},
        {"furcation_buccal": [5]},
        {"furcation_lingual": [0, 1, 2]},
    ],
)
def test_rejects_invalid_metrics(tooth_patch):
    with pytest.raises(ValidationError):
        ChartUpdatePayload(data={"16": tooth_patch})


@pytest.mark.asyncio
async def test_dsl_audit_flushes_buffer_and_saves_pre_dsl_snapshot(client):
    admin = auth(await login(client, "admin", ADMIN_PW))
    await client.post(
        "/api/admin/users",
        json={"username": "dsldoc", "email": "dsldoc@example.com", "password": "DocPass1!"},
        headers=admin,
    )
    headers = auth(await login(client, "dsldoc", "DocPass1!"))
    patient = (
        await client.post(
            "/api/patients",
            json={"name": "DSL测试", "record_no": "DSL-1", "gender": "male", "birth_date": "1985-01-01"},
            headers=headers,
        )
    ).json()
    chart = (
        await client.post(
            f"/api/patients/{patient['id']}/charts",
            json={"chart_date": "2026-12-26", "data": {"16": _tooth([2, 2, 2])}},
            headers=headers,
        )
    ).json()
    cid = chart["id"]

    await client.post(f"/api/patients/{patient['id']}/lock", json={"holder_id": "tab-dsl"}, headers=headers)

    # First a regular buffered edit
    r1 = await client.put(
        f"/api/charts/{cid}",
        json={"data": {"16": _tooth([3, 2, 2])}, "lock_holder_id": "tab-dsl"},
        headers=headers,
    )
    assert r1.status_code == 200, r1.text

    # Then a DSL apply with v2 audit metadata
    digest = "a" * 64
    r2 = await client.put(
        f"/api/charts/{cid}",
        json={
            "data": {"16": _tooth([5, 6, 7])},
            "lock_holder_id": "tab-dsl",
            "audit_source": "dsl",
            "dsl_meta": {
                "dsl_version": 2,
                "dsl_source": "manual",
                "patch_count": 3,
                "dsl_sha256": digest.upper(),
            },
        },
        headers=headers,
    )
    assert r2.status_code == 200, r2.text

    audit = (await client.get(f"/api/charts/{cid}/audit", headers=headers)).json()["items"]
    actions = [e["action"] for e in audit]
    assert "chart.update" in actions
    assert "chart.dsl_apply" in actions
    dsl_event = next(e for e in audit if e["action"] == "chart.dsl_apply")
    assert dsl_event["metadata"]["source"] == "dsl"
    assert dsl_event["metadata"]["dsl_version"] == 2
    assert dsl_event["metadata"]["dsl_source"] == "manual"
    assert dsl_event["metadata"]["patch_count"] == 3
    assert dsl_event["metadata"]["dsl_sha256"] == digest

    import uuid as _uuid
    from sqlalchemy import select as _select
    from app.db import async_session_maker as _maker
    from app.models import ChartSnapshot as _Snap

    async with _maker() as db:
        reasons = list(
            (await db.execute(_select(_Snap.reason).where(_Snap.chart_id == _uuid.UUID(cid))))
            .scalars()
            .all()
        )
    assert "pre_dsl" in reasons


def test_rejects_invalid_dsl_meta():
    with pytest.raises(ValidationError):
        ChartUpdatePayload(
            data={"16": _tooth()},
            dsl_meta={"dsl_version": 2, "patient_name": "PII"},
        )
    with pytest.raises(ValidationError):
        ChartUpdatePayload(
            data={"16": _tooth()},
            dsl_meta={"dsl_version": 2, "dsl_sha256": "not-hex"},
        )
