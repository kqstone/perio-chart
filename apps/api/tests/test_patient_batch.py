from __future__ import annotations

from tests.conftest import auth, login
from tests.test_api import register_user


async def test_batch_export_import_conflicts_and_delete(client, mail_codes):
    await register_user(client, mail_codes, "batcher", "batcher@example.com")
    headers = auth(await login(client, "batcher", "UserPass1!"))

    ids = []
    for record_no, name in (("B001", "甲"), ("B002", "乙")):
        res = await client.post(
            "/api/patients",
            json={"name": name, "record_no": record_no, "gender": "female"},
            headers=headers,
        )
        assert res.status_code == 201, res.text
        patient = res.json()
        ids.append(patient["id"])
        res = await client.post(
            f"/api/patients/{patient['id']}/charts",
            json={
                "chart_date": "2026-12-20",
                "data": {"16": {"pd_buccal": [5, 4, 3]}},
                "bone_loss_percent": 30,
                "smoking": "light",
                "systemic": "none",
            },
            headers=headers,
        )
        assert res.status_code == 201, res.text

    res = await client.post(
        "/api/patients/batch-export", json={"patient_ids": ids}, headers=headers
    )
    assert res.status_code == 200, res.text
    pkg = res.json()
    assert pkg["format"] == "perio-chart-patient-export"
    assert pkg["schema_version"] == 2
    assert len(pkg["patients"]) == 2
    assert pkg["patients"][0]["charts"][0]["smoking"] == "light"

    # Default conflict strategy is skip.
    res = await client.post(
        "/api/patients/batch-import", json={"package": pkg}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["skipped"] == 2 and res.json()["imported"] == 0

    # Rename keeps both copies with a suffix.
    res = await client.post(
        "/api/patients/batch-import",
        json={"package": pkg, "conflict_strategy": "rename"},
        headers=headers,
    )
    assert res.json()["renamed"] == 2 and res.json()["charts"] == 2
    res = await client.get("/api/patients?q=B001-导入", headers=headers)
    assert res.json()["total"] == 1

    # Overwrite replaces charts of the original patient.
    pkg["patients"][0]["name"] = "甲改"
    res = await client.post(
        "/api/patients/batch-import",
        json={"package": {"format": pkg["format"], "schema_version": 1,
                          "patients": [pkg["patients"][0]]},
              "conflict_strategy": "overwrite"},
        headers=headers,
    )
    assert res.json()["overwritten"] == 1
    res = await client.get(f"/api/patients/{ids[0]}", headers=headers)
    assert res.json()["name"] == "甲改"
    assert len(res.json()["charts"]) == 1

    # Invalid package version is rejected by schema validation.
    bad = {**pkg, "schema_version": 99}
    res = await client.post(
        "/api/patients/batch-import", json={"package": bad}, headers=headers
    )
    assert res.status_code == 422

    # Batch delete soft-deletes patients and charts, with audit events.
    res = await client.post(
        "/api/patients/batch-delete", json={"patient_ids": ids}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json() == {"deleted": 2, "charts": 2}
    assert (await client.get(f"/api/patients/{ids[0]}", headers=headers)).status_code == 404
    res = await client.get("/api/patients?q=B00", headers=headers)
    assert res.json()["total"] == 2  # renamed copies remain
