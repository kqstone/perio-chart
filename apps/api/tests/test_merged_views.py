"""Merged-view persistence: REST CRUD, export/import v2, sync entity."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update

from app.config import settings
from app.db import async_session_maker
from app.models import AuditEvent, MergedView, SyncChangelog
from tests.conftest import auth, login
from tests.test_sync_protocol import _bind_device, _create_user, _iso

USER_PW = "UserPass1!"


@pytest.fixture
def sync_on(monkeypatch):
    monkeypatch.setattr(settings, "SYNC_ENABLED", True)
    return settings


async def _register(client, username, email):
    from account_kit.config import get_config

    get_config().register_email_code_required = False
    try:
        res = await client.post(
            "/api/v1/auth/register",
            json={"username": username, "email": email, "password": USER_PW},
        )
    finally:
        get_config().register_email_code_required = True
    assert res.status_code == 200, res.text
    return auth(await login(client, username, USER_PW))


async def _patient_with_charts(client, headers, record_no, dates=("2026-12-01", "2026-12-10", "2026-12-20")):
    res = await client.post(
        "/api/patients",
        json={"name": "合并患者", "record_no": record_no},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    patient = res.json()
    chart_ids = []
    for chart_date in dates:
        res = await client.post(
            f"/api/patients/{patient['id']}/charts",
            json={"chart_date": chart_date, "data": {"16": {"pd_buccal": [5, 4, 3]}}},
            headers=headers,
        )
        assert res.status_code == 201, res.text
        chart_ids.append(res.json()["id"])
    return patient["id"], chart_ids


async def test_merged_view_crud_lock_optimistic_mutual_and_source_delete(client):
    headers = await _register(client, "mv_crud", "mv_crud@example.com")
    other = await _register(client, "mv_other", "mv_other@example.com")
    patient_id, charts = await _patient_with_charts(client, headers, "MV-001")
    base = f"/api/patients/{patient_id}/merged-views"

    # Owner isolation: another owner sees neither patient nor views.
    assert (await client.get(base, headers=other)).status_code == 404

    # Validation: <2 sources (schema), bad resolution, foreign source.
    res = await client.post(base, json={"source_ids": [charts[0]]}, headers=headers)
    assert res.status_code == 422
    res = await client.post(
        base,
        json={
            "source_ids": charts[:2],
            "resolutions": {"16.pd_buccal.0": charts[2]},
        },
        headers=headers,
    )
    assert res.status_code == 400
    assert res.json()["detail"]["code"] == "MERGED_VIEW_RESOLUTION_INVALID"
    res = await client.post(
        base,
        json={"source_ids": [charts[0], str(uuid.uuid4())]},
        headers=headers,
    )
    assert res.status_code == 400
    assert res.json()["detail"]["code"] == "MERGED_VIEW_SOURCE_INVALID"

    # Create: display_date defaults to earliest source date.
    res = await client.post(
        base,
        json={
            "source_ids": [charts[1], charts[0], charts[1]],
            "strategy": "latest",
            "resolutions": {"16.pd_buccal.0": charts[1]},
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text
    view = res.json()
    assert view["source_ids"] == [charts[1], charts[0]]  # order kept, deduped
    assert view["display_date"] == "2026-12-01"
    assert view["strategy"] == "latest"
    assert view["version"] == 1
    assert view["is_conflict_copy"] is False

    # Same-source mutual exclusion.
    res = await client.post(
        base, json={"source_ids": [charts[1], charts[2]]}, headers=headers
    )
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "MERGED_VIEW_SOURCE_IN_USE"
    assert detail["merged_view_ids"] == [view["id"]]

    # Edit lease: another holder is refused, the holder passes.
    res = await client.post(
        f"/api/patients/{patient_id}/lock",
        json={"holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    res = await client.patch(
        f"{base}/{view['id']}",
        json={"strategy": "worst", "lock_holder_id": "tab-b"},
        headers=headers,
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "PATIENT_LOCKED"
    res = await client.patch(
        f"{base}/{view['id']}",
        json={"strategy": "worst", "expected_version": 99, "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "VERSION_CONFLICT"
    res = await client.patch(
        f"{base}/{view['id']}",
        json={"strategy": "worst", "expected_version": 1, "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == 2
    # No-op update does not bump the version.
    res = await client.patch(
        f"{base}/{view['id']}",
        json={"strategy": "worst", "lock_holder_id": "tab-a"},
        headers=headers,
    )
    assert res.json()["version"] == 2
    await client.post(
        f"/api/patients/{patient_id}/lock/release",
        json={"holder_id": "tab-a"},
        headers=headers,
    )

    # Deleting a source chart online is refused with the blocking view.
    res = await client.delete(f"/api/charts/{charts[0]}", headers=headers)
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "CHART_IN_MERGED_VIEW"
    assert detail["merged_view_ids"] == [view["id"]]

    # Deleting the view releases its sources (charts survive).
    res = await client.request(
        "DELETE",
        f"{base}/{view['id']}",
        json={"expected_version": 2},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    assert (await client.get(base, headers=headers)).json()["items"] == []
    res = await client.delete(f"/api/charts/{charts[0]}", headers=headers)
    assert res.status_code == 200, res.text

    # Ordinary audit events were recorded for create/update/delete.
    async with async_session_maker() as db:
        actions = (
            await db.scalars(
                select(AuditEvent.action).where(
                    AuditEvent.entity_type == "merged_view",
                    AuditEvent.patient_id == uuid.UUID(patient_id),
                )
            )
        ).all()
    assert actions.count("merged_view.create") == 1
    assert actions.count("merged_view.update") == 1
    assert actions.count("merged_view.delete") == 1


async def test_patient_delete_cascades_merged_views(client):
    headers = await _register(client, "mv_cascade", "mv_cascade@example.com")
    patient_id, charts = await _patient_with_charts(client, headers, "MV-002")
    res = await client.post(
        f"/api/patients/{patient_id}/merged-views",
        json={"source_ids": charts[:2]},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    view_id = res.json()["id"]

    res = await client.delete(f"/api/patients/{patient_id}", headers=headers)
    assert res.status_code == 200, res.text
    async with async_session_maker() as db:
        view = await db.get(MergedView, uuid.UUID(view_id))
        assert view.deleted_at is not None
        logs = (
            await db.scalars(
                select(SyncChangelog)
                .where(
                    SyncChangelog.entity_type == "merged_view",
                    SyncChangelog.entity_id == uuid.UUID(view_id),
                )
                .order_by(SyncChangelog.seq.asc())
            )
        ).all()
        assert [(log.op, log.entity_id) for log in logs] == [
            ("upsert", uuid.UUID(view_id)),
            ("delete", uuid.UUID(view_id)),
        ]


async def test_export_v2_import_remap_v1_and_bad_ref_blocks_whole_package(client):
    headers = await _register(client, "mv_export", "mv_export@example.com")
    patient_id, charts = await _patient_with_charts(client, headers, "MV-003")
    res = await client.post(
        f"/api/patients/{patient_id}/merged-views",
        json={
            "source_ids": [charts[2], charts[0]],
            "display_date": "2026-12-15",
            "strategy": "earliest",
            "resolutions": {"16.pd_buccal.0": charts[2]},
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text

    res = await client.post(
        "/api/patients/batch-export",
        json={"patient_ids": [patient_id]},
        headers=headers,
    )
    assert res.status_code == 200, res.text
    pkg = res.json()
    assert pkg["schema_version"] == 4
    exported = pkg["patients"][0]
    assert [c["export_id"] for c in exported["charts"]] == ["c0", "c1", "c2"]
    assert exported["merged_views"] == [
        {
            "source_refs": ["c2", "c0"],
            "display_date": "2026-12-15",
            "strategy": "earliest",
            "resolutions": {"16.pd_buccal.0": "c2"},
        }
    ]
    # No internal ids leak into the package.
    assert patient_id not in str(pkg)
    assert all(chart_id not in str(pkg) for chart_id in charts)

    # Shuffle the charts array: export_id references must still resolve.
    exported["charts"] = list(reversed(exported["charts"]))
    for attempt in range(2):  # repeat import never collides
        res = await client.post(
            "/api/patients/batch-import",
            json={"package": pkg, "conflict_strategy": "rename"},
            headers=headers,
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["renamed"] == 1
        assert body["merged_views"] == 1
        record_no = body["details"][0]["saved_record_no"]
        res = await client.get(f"/api/patients?q={record_no}", headers=headers)
        new_patient_id = res.json()["items"][0]["id"]
        res = await client.get(f"/api/patients/{new_patient_id}", headers=headers)
        new_charts = {c["chart_date"]: c["id"] for c in res.json()["charts"]}
        res = await client.get(
            f"/api/patients/{new_patient_id}/merged-views", headers=headers
        )
        items = res.json()["items"]
        assert len(items) == 1
        assert items[0]["source_ids"] == [
            new_charts["2026-12-20"],
            new_charts["2026-12-01"],
        ]
        assert items[0]["resolutions"] == {
            "16.pd_buccal.0": new_charts["2026-12-20"]
        }
        assert items[0]["display_date"] == "2026-12-15"
        assert items[0]["strategy"] == "earliest"

    # v1 package (no export_id / merged_views) still imports.
    v1 = {
        "format": "perio-chart-patient-export",
        "schema_version": 1,
        "patients": [
            {
                "record_no": "MV-V1",
                "name": "旧包患者",
                "charts": [{"chart_date": "2026-11-01", "data": {}}],
            }
        ],
    }
    res = await client.post(
        "/api/patients/batch-import", json={"package": v1}, headers=headers
    )
    assert res.status_code == 200, res.text
    assert res.json()["imported"] == 1
    assert res.json()["merged_views"] == 0

    # Bad reference blocks the whole package: even the valid first
    # patient must not be imported.
    bad = {
        "format": "perio-chart-patient-export",
        "schema_version": 2,
        "patients": [
            {"record_no": "MV-GOOD", "name": "好患者", "charts": []},
            {
                "record_no": "MV-BAD",
                "name": "坏引用",
                "charts": [
                    {"export_id": "c0", "chart_date": "2026-11-01", "data": {}},
                    {"export_id": "c1", "chart_date": "2026-11-02", "data": {}},
                ],
                "merged_views": [
                    {
                        "source_refs": ["c0", "c9"],
                        "display_date": "2026-11-01",
                        "strategy": "worst",
                        "resolutions": {},
                    }
                ],
            },
        ],
    }
    res = await client.post(
        "/api/patients/batch-import", json={"package": bad}, headers=headers
    )
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "IMPORT_PACKAGE_INVALID"
    res = await client.get("/api/patients?q=MV-GOOD", headers=headers)
    assert res.json()["total"] == 0


async def _push(client, token, mutations, sent_at=None):
    res = await client.post(
        "/api/v1/sync/push",
        headers=auth(token),
        json={
            "client_sent_at": _iso(sent_at),
            "mutations": mutations,
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["results"]


def _mutation(entity_type, entity_id, op, patch=None, base_version=None, updated_at=None):
    return {
        "mutation_id": str(uuid.uuid4()),
        "entity_type": entity_type,
        "entity_id": str(entity_id),
        "op": op,
        "base_version": base_version,
        "patch": patch,
        "client_updated_at": _iso(updated_at),
    }


async def test_sync_merged_view_create_pull_snapshot_and_collisions(client, sync_on):
    uname = f"mv_sync_{uuid.uuid4().hex[:6]}"
    user = await _create_user(uname, f"{uname}@example.com")
    owner_id = uuid.UUID(user["id"])
    tok_a, _, web_token = await _bind_device(uname, device_name="A")
    tok_b, _, _ = await _bind_device(uname, device_name="B")
    headers = auth(web_token)
    patient_id, charts = await _patient_with_charts(client, headers, "MV-SYNC")
    now = datetime.now(timezone.utc)

    # Create a merged view via sync push.
    view_id = str(uuid.uuid4())
    results = await _push(
        client,
        tok_a,
        [
            _mutation(
                "merged_view",
                view_id,
                "upsert",
                {
                    "patient_id": patient_id,
                    "source_ids": charts[:2],
                    "display_date": "2026-12-01",
                    "strategy": "worst",
                    "resolutions": {},
                },
                updated_at=now,
            )
        ],
        sent_at=now,
    )
    assert results[0]["status"] == "applied", results

    # Other device pulls it; preflight/snapshot include the entity.
    pull = await client.get(
        "/api/v1/sync/pull", params={"after_seq": 0}, headers=auth(tok_b)
    )
    events = [e for e in pull.json()["events"] if e["entity_type"] == "merged_view"]
    assert len(events) == 1
    assert events[0]["changed_fields"]["source_ids"] == charts[:2]
    preflight = await client.get("/api/v1/sync/preflight", headers=auth(tok_b))
    assert preflight.json()["counts"]["merged_views"] == 1
    snapshot = await client.get(
        "/api/v1/sync/snapshot",
        params={"entity_type": "merged_view"},
        headers=auth(tok_b),
    )
    assert snapshot.json()["items"][0]["row"]["id"] == view_id

    # Offline same-source collision, older proposal loses -> inactive copy.
    loser_id = str(uuid.uuid4())
    old = now - timedelta(hours=2)
    results = await _push(
        client,
        tok_b,
        [
            _mutation(
                "merged_view",
                loser_id,
                "upsert",
                {
                    "patient_id": patient_id,
                    "source_ids": [charts[1], charts[2]],
                    "display_date": "2026-12-10",
                    "strategy": "latest",
                    "resolutions": {},
                },
                updated_at=old,
            )
        ],
        sent_at=now,
    )
    assert results[0]["status"] == "conflict_resolved", results
    assert results[0]["winner"] == "server"
    assert results[0]["copy_entity_id"] == loser_id
    async with async_session_maker() as db:
        loser = await db.get(MergedView, uuid.UUID(loser_id))
        assert loser.conflict_of_id == uuid.UUID(view_id)
        assert loser.deleted_at is None
    # Active list still shows only the winner.
    res = await client.get(
        f"/api/patients/{patient_id}/merged-views", headers=headers
    )
    assert [v["id"] for v in res.json()["items"]] == [view_id]

    # Newer proposal wins: the previous active view is demoted to a copy.
    async with async_session_maker() as db:
        await db.execute(
            update(MergedView)
            .where(MergedView.id == uuid.UUID(view_id))
            .values(updated_at=now - timedelta(hours=3))
        )
        await db.commit()
    winner_id = str(uuid.uuid4())
    results = await _push(
        client,
        tok_b,
        [
            _mutation(
                "merged_view",
                winner_id,
                "upsert",
                {
                    "patient_id": patient_id,
                    "source_ids": [charts[1], charts[2]],
                    "display_date": "2026-12-10",
                    "strategy": "latest",
                    "resolutions": {},
                },
                updated_at=now,
            )
        ],
        sent_at=now,
    )
    assert results[0]["status"] == "conflict_resolved", results
    assert results[0]["winner"] == "client"
    assert results[0]["copy_entity_ids"] == [view_id]
    async with async_session_maker() as db:
        demoted = await db.get(MergedView, uuid.UUID(view_id))
        assert demoted.conflict_of_id == uuid.UUID(winner_id)
    res = await client.get(
        f"/api/patients/{patient_id}/merged-views", headers=headers
    )
    assert [v["id"] for v in res.json()["items"]] == [winner_id]

    # Offline source-chart delete wins: active view demoted, not zombie.
    async with async_session_maker() as db:
        from app.models import Chart

        chart_row = await db.get(Chart, uuid.UUID(charts[1]))
        chart_version = int(chart_row.version or 1)
    results = await _push(
        client,
        tok_a,
        [
            _mutation(
                "chart", charts[1], "delete", None,
                base_version=chart_version, updated_at=now,
            )
        ],
        sent_at=now,
    )
    assert results[0]["status"] == "applied", results
    assert results[0]["demoted_merged_view_ids"] == [winner_id]
    res = await client.get(
        f"/api/patients/{patient_id}/merged-views", headers=headers
    )
    assert res.json()["items"] == []

    # Creating a view over the deleted source does not wedge the queue:
    # it lands as an inactive conflict copy.
    orphan_id = str(uuid.uuid4())
    results = await _push(
        client,
        tok_a,
        [
            _mutation(
                "merged_view",
                orphan_id,
                "upsert",
                {
                    "patient_id": patient_id,
                    "source_ids": [charts[1], charts[2]],
                    "display_date": "2026-12-10",
                    "strategy": "worst",
                    "resolutions": {},
                },
                updated_at=now,
            )
        ],
        sent_at=now,
    )
    assert results[0]["status"] == "conflict_resolved", results
    assert results[0]["winner"] == "delete"
    async with async_session_maker() as db:
        orphan = await db.get(MergedView, uuid.UUID(orphan_id))
        assert orphan.conflict_of_id == uuid.UUID(orphan_id)
        # Audit trail carries the sync channel metadata.
        events = (
            await db.scalars(
                select(AuditEvent).where(
                    AuditEvent.owner_id == owner_id,
                    AuditEvent.entity_type == "merged_view",
                )
            )
        ).all()
        assert events
        assert all(
            e.event_metadata.get("channel") == "desktop_sync" for e in events
        )


async def test_sync_batch_order_and_patient_delete_cascade(client, sync_on):
    uname = f"mv_batch_{uuid.uuid4().hex[:6]}"
    await _create_user(uname, f"{uname}@example.com")
    tok_a, _, web_token = await _bind_device(uname, device_name="A")
    headers = auth(web_token)
    now = datetime.now(timezone.utc)

    # One offline batch, deliberately sent merged-view-first: the server
    # applies patient -> charts -> merged_view.
    patient_id = str(uuid.uuid4())
    chart_a, chart_b = str(uuid.uuid4()), str(uuid.uuid4())
    view_id = str(uuid.uuid4())
    mutations = [
        _mutation(
            "merged_view", view_id, "upsert",
            {
                "patient_id": patient_id,
                "source_ids": [chart_a, chart_b],
                "display_date": "2026-12-01",
                "strategy": "worst",
                "resolutions": {},
            },
            updated_at=now,
        ),
        _mutation(
            "chart", chart_b, "upsert",
            {"patient_id": patient_id, "chart_date": "2026-12-10", "data": {}},
            updated_at=now,
        ),
        _mutation(
            "patient", patient_id, "upsert",
            {"name": "批量患者", "record_no": "MV-BATCH"},
            updated_at=now,
        ),
        _mutation(
            "chart", chart_a, "upsert",
            {"patient_id": patient_id, "chart_date": "2026-12-01", "data": {}},
            updated_at=now,
        ),
    ]
    results = await _push(client, tok_a, mutations, sent_at=now)
    assert all(r["status"] == "applied" for r in results), results
    res = await client.get(
        f"/api/patients/{patient_id}/merged-views", headers=headers
    )
    assert [v["id"] for v in res.json()["items"]] == [view_id]

    # Release + delete sources in one batch (sent delete-first).
    mutations = [
        _mutation("chart", chart_a, "delete", None, base_version=1, updated_at=now),
        _mutation("merged_view", view_id, "delete", None, base_version=1, updated_at=now),
        _mutation("chart", chart_b, "delete", None, base_version=1, updated_at=now),
    ]
    results = await _push(client, tok_a, mutations, sent_at=now)
    assert all(r["status"] == "applied" for r in results), results

    # Patient delete via sync cascades to merged views.
    patient2, charts2 = await _patient_with_charts(client, headers, "MV-BATCH2")
    res = await client.post(
        f"/api/patients/{patient2}/merged-views",
        json={"source_ids": charts2[:2]},
        headers=headers,
    )
    view2_id = res.json()["id"]
    res = await client.get(f"/api/patients/{patient2}", headers=headers)
    results = await _push(
        client,
        tok_a,
        [
            _mutation(
                "patient", patient2, "delete", None,
                base_version=res.json()["version"], updated_at=now,
            )
        ],
        sent_at=now,
    )
    assert results[0]["status"] == "applied", results
    async with async_session_maker() as db:
        view2 = await db.get(MergedView, uuid.UUID(view2_id))
        assert view2.deleted_at is not None


@pytest.mark.skipif(
    __import__("tests.conftest", fromlist=["BACKEND"]).BACKEND != "sqlite",
    reason="sqlite backend only",
)
async def test_sqlite_v2_to_v3_changelog_check_widened(tmp_path):
    """Existing standalone DB: sync_changelog CHECK rebuild preserves
    rows and admits merged_view; merged_views table is created."""
    from sqlalchemy import text as sql_text
    from sqlalchemy.ext.asyncio import create_async_engine

    from app.sqlite_init import SQLITE_SCHEMA_VERSION, init_sqlite_db

    owner = uuid.uuid4()
    url = f"sqlite+aiosqlite:///{(tmp_path / 'v2.db').as_posix()}"
    engine = create_async_engine(url).execution_options(
        schema_translate_map={"auth": None}
    )
    try:
        async with engine.begin() as conn:
            await conn.execute(
                sql_text(
                    "CREATE TABLE sync_changelog ("
                    "owner_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, "
                    "entity_type VARCHAR(32) NOT NULL, "
                    "entity_id VARCHAR(32) NOT NULL, "
                    "op VARCHAR(16) NOT NULL, "
                    "entity_version INTEGER NOT NULL, changed_fields JSONB, "
                    "source_device_id VARCHAR(32), actor_user_id VARCHAR(32), "
                    "client_mutation_id VARCHAR(64), "
                    "is_conflict_copy BOOLEAN DEFAULT false NOT NULL, "
                    "created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, "
                    "CONSTRAINT pk_sync_changelog PRIMARY KEY (owner_id, seq), "
                    "CONSTRAINT entity_type CHECK (entity_type IN "
                    "('patient', 'chart', 'app_setting')), "
                    "CONSTRAINT op CHECK (op IN ('upsert', 'delete')))"
                )
            )
            await conn.execute(
                sql_text(
                    "INSERT INTO sync_changelog (owner_id, seq, entity_type, "
                    "entity_id, op, entity_version) VALUES "
                    "(:owner, 1, 'patient', :eid, 'upsert', 1)"
                ),
                {"owner": owner.hex, "eid": uuid.uuid4().hex},
            )
            await conn.execute(
                sql_text(
                    "CREATE TABLE perio_schema_version ("
                    "id INTEGER PRIMARY KEY, version INTEGER NOT NULL)"
                )
            )
            await conn.execute(
                sql_text("INSERT INTO perio_schema_version VALUES (1, 2)")
            )

        assert await init_sqlite_db(engine) == SQLITE_SCHEMA_VERSION >= 3
        assert await init_sqlite_db(engine) == SQLITE_SCHEMA_VERSION  # idempotent

        async with engine.begin() as conn:
            await conn.execute(
                sql_text(
                    "INSERT INTO sync_changelog (owner_id, seq, entity_type, "
                    "entity_id, op, entity_version) VALUES "
                    "(:owner, 2, 'merged_view', :eid, 'upsert', 1)"
                ),
                {"owner": owner.hex, "eid": uuid.uuid4().hex},
            )
            rows = (
                await conn.execute(
                    sql_text(
                        "SELECT seq, entity_type FROM sync_changelog "
                        "ORDER BY seq"
                    )
                )
            ).all()
            assert rows == [(1, "patient"), (2, "merged_view")]
            tables = {
                row[0]
                for row in (
                    await conn.execute(
                        sql_text(
                            "SELECT name FROM sqlite_master WHERE type='table'"
                        )
                    )
                ).all()
            }
            assert "merged_views" in tables
    finally:
        await engine.dispose()
