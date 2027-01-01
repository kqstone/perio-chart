from __future__ import annotations

import hashlib

from tests.conftest import auth, login
from tests.test_api import register_user


async def test_pra_detail_cigs_hba1c_and_audit_dsl_patch(client, mail_codes):
    await register_user(client, mail_codes, "dsl_pra", "dsl_pra@example.com")
    headers = auth(await login(client, "dsl_pra", "UserPass1!"))

    # Create virtual patient (no real PII)
    res = await client.post(
        "/api/patients",
        json={"name": "虚拟患者甲", "record_no": "SIM-PRA-001", "gender": "male"},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    pid = res.json()["id"]

    # Auto-fold cigs=12 -> smoking='light', hba1c=6.8 -> systemic='present'
    res = await client.post(
        f"/api/patients/{pid}/charts",
        json={
            "chart_date": "2026-12-01",
            "smoking_cigs_per_day": 12,
            "hba1c": 6.8,
            "data": {"16": {"probing_depth_buccal": [5, 4, 6]}},
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text
    c1 = res.json()
    assert c1["smoking"] == "light"
    assert c1["smoking_cigs_per_day"] == 12
    assert c1["systemic"] == "present"
    assert c1["hba1c"] == 6.8

    # Reject out-of-range and contradictory payloads (422)
    for bad in (
        {"smoking_cigs_per_day": 201},
        {"smoking_cigs_per_day": -1},
        {"hba1c": 2.9},
        {"hba1c": 20.1},
        {"smoking": "none", "smoking_cigs_per_day": 5},
        {"smoking": "light", "smoking_cigs_per_day": 25},
        {"systemic": "none", "hba1c": 6.5},
    ):
        r = await client.put(f"/api/charts/{c1['id']}", json=bad, headers=headers)
        assert r.status_code == 422, f"expected 422 for {bad}, got {r.status_code}: {r.text}"

    # DSL apply writes dsl_patch + dsl_patch_sha256 without PII
    res = await client.put(
        f"/api/charts/{c1['id']}",
        json={
            "smoking_cigs_per_day": 22,
            "hba1c": 7.5,
            "data": {"16": {"probing_depth_buccal": [6, 4, 7]}},
            "audit_source": "dsl",
        },
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["smoking"] == "heavy"
    assert res.json()["smoking_cigs_per_day"] == 22

    # Export marker supports export.perio
    res = await client.post(
        f"/api/charts/{c1['id']}/audit-events",
        json={"action": "export.perio"},
        headers=headers,
    )
    assert res.status_code == 200, res.text

    audit = (await client.get(f"/api/charts/{c1['id']}/audit", headers=headers)).json()["items"]
    dsl_ev = next(e for e in audit if e["action"] == "chart.dsl_apply")
    meta = dsl_ev["metadata"]
    assert "dsl_patch" in meta
    assert "cigs=22" in meta["dsl_patch"]
    assert "hba1c=7.5" in meta["dsl_patch"]
    assert "SIM-PRA-001" not in meta["dsl_patch"]
    assert "虚拟患者甲" not in meta["dsl_patch"]
    assert meta["dsl_patch_sha256"] == hashlib.sha256(meta["dsl_patch"].encode("utf-8")).hexdigest()
    assert any(e["action"] == "export.perio" for e in audit)

    # Batch export/import carries cigs & hba1c and sanitized audit_meta
    fake_sha = "a" * 64
    res = await client.post(
        "/api/patients/batch-export",
        json={
            "patient_ids": [pid],
            "audit_meta": {
                "export_format": "perio-pkg-v1",
                "package_sha256": fake_sha,
                "compressed": False,
                "pii_encrypted": True,
            },
        },
        headers=headers,
    )
    assert res.status_code == 200, res.text
    pkg = res.json()
    assert pkg["patients"][0]["charts"][0]["smoking_cigs_per_day"] == 22
    assert pkg["patients"][0]["charts"][0]["hba1c"] == 7.5

    # Reject unknown / sensitive key in audit_meta (e.g. passphrase)
    res = await client.post(
        "/api/patients/batch-export",
        json={"patient_ids": [pid], "audit_meta": {"passphrase": "secret"}},
        headers=headers,
    )
    assert res.status_code == 422

    # Rename import preserves cigs/hba1c and records import audit metadata
    res = await client.post(
        "/api/patients/batch-import",
        json={
            "package": pkg,
            "conflict_strategy": "rename",
            "audit_meta": {
                "import_format": "perio-pkg-v1",
                "package_sha256": fake_sha,
                "compressed": False,
                "pii_encrypted": True,
            },
        },
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["renamed"] == 1
    p_audit = (await client.get(f"/api/patients/{pid}/audit", headers=headers)).json()["items"]
    assert p_audit
    export_ev = next(e for e in p_audit if e["action"] == "patient.export")
    assert export_ev["metadata"]["export_format"] == "perio-pkg-v1"
    assert export_ev["metadata"]["pii_encrypted"] is True
    assert export_ev["metadata"]["package_sha256"] == fake_sha

    # Changing smoking tier without sending smoking_cigs_per_day clears contradictory count
    res = await client.put(
        f"/api/charts/{c1['id']}",
        json={"smoking": "light"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["smoking"] == "light"
    assert res.json()["smoking_cigs_per_day"] is None
