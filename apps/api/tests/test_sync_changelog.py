from __future__ import annotations

import asyncio
import uuid

from sqlalchemy import delete, select, text

from app.config import settings
from app.db import async_session_maker
from app.models import AuditEvent, Chart, Patient, SyncChangelog, SyncOwnerCounter
from app.sync_changelog import append_changelog
from tests.conftest import BACKEND, auth, login
from tests.test_api import ADMIN_PW, USER_PW, register_user


async def _register_user(client, mail_codes, username: str, email: str) -> dict:
    # Other test modules share the session DB and IP; clear account-kit's
    # send-code counter before registering additional test owners.
    if BACKEND == "sqlite":
        # Standalone uses account-kit's in-memory state backend, so
        # clearing the DB table would not reset the send-code cap.
        from account_kit.state import memory_counters

        memory_counters.clear_all()
    async with async_session_maker() as db:
        # SQLite has no auth schema (schema_translate_map auth -> None).
        table = "rate_limit_counters" if BACKEND == "sqlite" else "auth.rate_limit_counters"
        await db.execute(text(f"DELETE FROM {table}"))
        await db.commit()
    return await register_user(client, mail_codes, username, email)


async def _owner_logs(owner_id: uuid.UUID) -> list[SyncChangelog]:
    async with async_session_maker() as db:
        rows = (
            await db.execute(
                select(SyncChangelog)
                .where(SyncChangelog.owner_id == owner_id)
                .order_by(SyncChangelog.seq.asc())
            )
        ).scalars().all()
        return list(rows)


async def test_patient_create_update_noop_and_delete_cascade(client, mail_codes):
    assert settings.SYNC_ENABLED is False  # Changelog writes regardless of SYNC_ENABLED.
    user = await _register_user(client, mail_codes, "cl_owner1", "cl_owner1@example.com")
    owner_id = uuid.UUID(user["id"])
    headers = auth(await login(client, "cl_owner1", USER_PW))

    # 1. Create patient -> 1 changelog with all initial columns + updated_at.
    res = await client.post(
        "/api/patients",
        json={
            "name": "陈一",
            "record_no": "CL-001",
            "gender": "male",
            "birth_date": "1990-05-06",
            "phone": "13800001111",
            "id_card": "11010119900506001x",
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text
    p = res.json()
    p_id = uuid.UUID(p["id"])

    logs = await _owner_logs(owner_id)
    assert len(logs) == 1
    assert logs[0].seq == 1
    assert logs[0].entity_type == "patient"
    assert logs[0].entity_id == p_id
    assert logs[0].op == "upsert"
    assert logs[0].entity_version == 1
    assert logs[0].source_device_id is None
    assert logs[0].actor_user_id == owner_id
    assert set(logs[0].changed_fields.keys()) == {
        "record_no",
        "name",
        "gender",
        "birth_date",
        "phone",
        "id_card",
        "updated_at",
    }
    assert logs[0].changed_fields["id_card"] == "11010119900506001X"

    # 2. Update patient -> only changed columns + updated_at.
    res = await client.put(
        f"/api/patients/{p['id']}", json={"phone": "13900002222"}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == 2
    logs = await _owner_logs(owner_id)
    assert len(logs) == 2
    assert logs[1].seq == 2
    assert logs[1].entity_version == 2
    assert set(logs[1].changed_fields.keys()) == {"phone", "updated_at"}
    assert logs[1].changed_fields["phone"] == "13900002222"

    # 3. No-op update -> no new changelog, version unchanged.
    res = await client.put(
        f"/api/patients/{p['id']}", json={"phone": " 13900002222 "}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == 2
    assert len(await _owner_logs(owner_id)) == 2

    # 4. Create 2 charts -> chart changelogs only; parent patient server_seq untouched.
    async with async_session_maker() as db:
        patient_row = await db.get(Patient, p_id)
        p_seq_before = patient_row.server_seq
        p_updated_before = patient_row.updated_at

    c_ids = []
    for dt in ("2026-12-01", "2026-12-02"):
        res = await client.post(
            f"/api/patients/{p['id']}/charts",
            json={
                "chart_date": dt,
                "data": {"11": {"mobility": 1}},
                "smoking": "none",
                "systemic": "none",
            },
            headers=headers,
        )
        assert res.status_code == 201, res.text
        c_ids.append(uuid.UUID(res.json()["id"]))

    async with async_session_maker() as db:
        patient_row = await db.get(Patient, p_id)
        assert patient_row.server_seq == p_seq_before
        assert patient_row.version == 2
        assert patient_row.updated_at >= p_updated_before

    logs = await _owner_logs(owner_id)
    assert len(logs) == 4
    assert all(l.entity_type == "chart" and l.op == "upsert" for l in logs[2:])
    assert {
        "patient_id",
        "chart_date",
        "data",
        "bone_loss_percent",
        "smoking",
        "systemic",
        "visible_items",
        "conflict_of_id",
        "updated_at",
    }.issubset(logs[2].changed_fields.keys())
    assert logs[2].changed_fields["patient_id"] == p["id"]

    # 5. Cascade delete patient -> 1 patient delete + 2 chart deletes.
    res = await client.delete(f"/api/patients/{p['id']}", headers=headers)
    assert res.status_code == 200, res.text
    logs = await _owner_logs(owner_id)
    assert len(logs) == 7
    assert [l.seq for l in logs] == [1, 2, 3, 4, 5, 6, 7]
    del_logs = logs[4:]
    assert del_logs[0].entity_type == "patient"
    assert del_logs[0].entity_id == p_id
    assert del_logs[0].op == "delete"
    assert del_logs[0].changed_fields is None
    assert del_logs[0].entity_version == 3
    assert {l.entity_id for l in del_logs[1:]} == set(c_ids)
    assert all(
        l.entity_type == "chart" and l.op == "delete" and l.changed_fields is None and l.entity_version == 2
        for l in del_logs[1:]
    )


async def test_chart_autosave_diff_and_noop(client, mail_codes):
    user = await _register_user(client, mail_codes, "cl_chart", "cl_chart@example.com")
    owner_id = uuid.UUID(user["id"])
    headers = auth(await login(client, "cl_chart", USER_PW))

    p = (await client.post("/api/patients", json={"name": "周二"}, headers=headers)).json()
    c = (
        await client.post(
            f"/api/patients/{p['id']}/charts",
            json={
                "chart_date": "2026-12-10",
                "data": {"16": {"probing_depth_buccal": [3, 3, 3]}},
                "smoking": "none",
                "systemic": "none",
            },
            headers=headers,
        )
    ).json()
    c_id = uuid.UUID(c["id"])

    # Web autosave PUT changing only smoking.
    res = await client.put(
        f"/api/charts/{c['id']}", json={"smoking": "light"}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == 2

    logs = await _owner_logs(owner_id)
    assert len(logs) == 3  # patient create, chart create, chart update
    assert logs[2].entity_type == "chart"
    assert logs[2].entity_id == c_id
    assert logs[2].entity_version == 2
    assert set(logs[2].changed_fields.keys()) == {"smoking", "updated_at"}
    assert logs[2].changed_fields["smoking"] == "light"

    # No-op PUT -> no new changelog, version unchanged.
    res = await client.put(
        f"/api/charts/{c['id']}", json={"smoking": "light"}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == 2
    assert len(await _owner_logs(owner_id)) == 3

    # Update JSONB data -> changed_fields has data + updated_at only.
    res = await client.put(
        f"/api/charts/{c['id']}",
        json={"data": {"16": {"probing_depth_buccal": [5, 3, 3]}}},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    logs = await _owner_logs(owner_id)
    assert len(logs) == 4
    assert set(logs[3].changed_fields.keys()) == {"data", "updated_at"}
    assert logs[3].changed_fields["data"] == {"16": {"probing_depth_buccal": [5, 3, 3]}}

    # Delete chart -> chart delete only, parent patient server_seq untouched.
    async with async_session_maker() as db:
        p_row = await db.get(Patient, uuid.UUID(p["id"]))
        p_seq_before = p_row.server_seq
    res = await client.delete(f"/api/charts/{c['id']}", headers=headers)
    assert res.status_code == 200, res.text
    async with async_session_maker() as db:
        p_row = await db.get(Patient, uuid.UUID(p["id"]))
        assert p_row.server_seq == p_seq_before
    logs = await _owner_logs(owner_id)
    assert len(logs) == 5
    assert logs[4].entity_type == "chart"
    assert logs[4].op == "delete"
    assert logs[4].changed_fields is None
    assert logs[4].entity_version == 4


async def test_batch_import_overwrite_and_batch_delete_changelog(client, mail_codes):
    user = await _register_user(client, mail_codes, "cl_batch", "cl_batch@example.com")
    owner_id = uuid.UUID(user["id"])
    headers = auth(await login(client, "cl_batch", USER_PW))

    pkg = {
        "format": "perio-chart-patient-export",
        "schema_version": 1,
        "patients": [
            {
                "record_no": "CB001",
                "name": "吴三",
                "gender": "female",
                "birth_date": "1988-08-08",
                "charts": [
                    {
                        "chart_date": "2026-12-15",
                        "data": {"11": {"mobility": 2}},
                        "smoking": "heavy",
                        "systemic": "none",
                    }
                ],
            }
        ],
    }
    # Initial import: 1 patient upsert + 1 chart upsert (patient seq < chart seq).
    res = await client.post(
        "/api/patients/batch-import", json={"package": pkg}, headers=headers
    )
    assert res.status_code == 200 and res.json()["imported"] == 1
    logs = await _owner_logs(owner_id)
    assert [(l.seq, l.entity_type, l.op) for l in logs] == [
        (1, "patient", "upsert"),
        (2, "chart", "upsert"),
    ]
    p_id = logs[0].entity_id
    old_c_id = logs[1].entity_id

    # Overwrite: old chart delete -> patient upsert -> new chart upsert.
    pkg["patients"][0]["name"] = "吴三改"
    res = await client.post(
        "/api/patients/batch-import",
        json={"package": pkg, "conflict_strategy": "overwrite"},
        headers=headers,
    )
    assert res.status_code == 200 and res.json()["overwritten"] == 1
    logs = await _owner_logs(owner_id)
    assert [(l.seq, l.entity_type, l.op) for l in logs[2:]] == [
        (3, "chart", "delete"),
        (4, "patient", "upsert"),
        (5, "chart", "upsert"),
    ]
    assert logs[2].entity_id == old_c_id
    assert logs[2].changed_fields is None
    assert logs[2].entity_version == 2
    assert logs[3].entity_id == p_id
    assert logs[3].entity_version == 2
    new_c_id = logs[4].entity_id
    assert new_c_id != old_c_id

    # Batch delete: patient delete + new chart delete.
    res = await client.post(
        "/api/patients/batch-delete", json={"patient_ids": [str(p_id)]}, headers=headers
    )
    assert res.status_code == 200 and res.json() == {"deleted": 1, "charts": 1}
    logs = await _owner_logs(owner_id)
    assert [(l.seq, l.entity_type, l.op) for l in logs[5:]] == [
        (6, "patient", "delete"),
        (7, "chart", "delete"),
    ]
    assert logs[5].entity_id == p_id and logs[5].changed_fields is None
    assert logs[6].entity_id == new_c_id and logs[6].changed_fields is None


async def test_admin_sync_retention_setting(client):
    admin = auth(await login(client, "admin", ADMIN_PW))

    res = await client.get("/api/admin/settings", headers=admin)
    assert res.status_code == 200, res.text
    assert res.json()["syncChangelogRetentionDays"] == 90

    res = await client.put(
        "/api/admin/settings",
        json={"syncChangelogRetentionDays": 180},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    assert res.json()["syncChangelogRetentionDays"] == 180
    assert res.json()["allowRegister"] is True

    for bad in (6, 0, -1, 3651):
        res = await client.put(
            "/api/admin/settings",
            json={"syncChangelogRetentionDays": bad},
            headers=admin,
        )
        assert res.status_code == 422, (bad, res.text)

    # Restore default for clean state.
    res = await client.put(
        "/api/admin/settings",
        json={"syncChangelogRetentionDays": 90},
        headers=admin,
    )
    assert res.status_code == 200 and res.json()["syncChangelogRetentionDays"] == 90


async def test_concurrent_same_owner_gapless_and_owner_isolation():
    owner_a = uuid.uuid4()
    owner_b = uuid.uuid4()
    n = 20

    async def write_one(owner_id: uuid.UUID, i: int) -> int:
        async with async_session_maker() as db:
            seq = await append_changelog(
                db,
                owner_id=owner_id,
                entity_type="patient",
                entity_id=uuid.uuid4(),
                op="upsert",
                entity_version=1,
                changed_fields={"name": f"并发-{i}"},
                actor_user_id=owner_id,
            )
            await db.commit()
            return seq

    seqs_a = await asyncio.gather(*(write_one(owner_a, i) for i in range(n)))
    seqs_b = await asyncio.gather(*(write_one(owner_b, i) for i in range(5)))

    assert sorted(seqs_a) == list(range(1, n + 1))
    assert sorted(seqs_b) == list(range(1, 6))

    async with async_session_maker() as db:
        ca = await db.get(SyncOwnerCounter, owner_a)
        cb = await db.get(SyncOwnerCounter, owner_b)
        assert ca.current_seq == n
        assert cb.current_seq == 5


async def test_changelog_decoupled_from_audit_events(client, mail_codes):
    user = await _register_user(client, mail_codes, "cl_decouple", "cl_decouple@example.com")
    owner_id = uuid.UUID(user["id"])
    headers = auth(await login(client, "cl_decouple", USER_PW))

    res = await client.post("/api/patients", json={"name": "郑四"}, headers=headers)
    assert res.status_code == 201, res.text
    p_id = uuid.UUID(res.json()["id"])

    async with async_session_maker() as db:
        audits_before = (
            await db.execute(
                select(AuditEvent).where(
                    AuditEvent.owner_id == owner_id, AuditEvent.entity_id == p_id
                )
            )
        ).scalars().all()
        assert len(audits_before) >= 1

        # Deleting sync_changelog rows must succeed and leave audit_events intact.
        await db.execute(delete(SyncChangelog).where(SyncChangelog.owner_id == owner_id))
        await db.commit()

        audits_after = (
            await db.execute(
                select(AuditEvent).where(
                    AuditEvent.owner_id == owner_id, AuditEvent.entity_id == p_id
                )
            )
        ).scalars().all()
        assert len(audits_after) == len(audits_before)
        assert len(await _owner_logs(owner_id)) == 0
