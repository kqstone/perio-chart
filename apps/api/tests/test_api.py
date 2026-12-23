from __future__ import annotations

from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"


async def register_user(client, mail_codes, username, email):
    res = await client.post(
        "/api/v1/auth/send-code", json={"email": email, "purpose": "register"}
    )
    assert res.status_code == 200, res.text
    code = mail_codes[(email, "register")]
    res = await client.post(
        "/api/v1/auth/register",
        json={"username": username, "email": email, "password": USER_PW, "code": code},
    )
    assert res.status_code == 200, res.text
    return res.json()


async def test_health_and_config(client):
    res = await client.get("/api/health")
    assert res.status_code == 200 and res.json() == {"ok": True}
    res = await client.get("/api/config")
    body = res.json()
    assert body["authMode"] == "local"
    assert body["allowRegister"] is True
    assert body["requireApproval"] is False


async def test_admin_login_and_me(client):
    token = await login(client, "admin", ADMIN_PW)
    res = await client.get("/api/v1/auth/me", headers=auth(token))
    assert res.status_code == 200
    assert res.json()["username"] == "admin"
    assert res.json()["is_admin"] is True


async def test_register_login_and_patient_chart_flow(client, mail_codes):
    user = await register_user(client, mail_codes, "alice", "alice@example.com")
    assert user["approval_status"] == "approved"
    token = await login(client, "alice", USER_PW)
    headers = auth(token)

    res = await client.post(
        "/api/patients",
        json={"name": "张三", "gender": "male", "birth_date": "1980-01-02", "record_no": "A001"},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    patient = res.json()
    assert isinstance(patient["id"], str)

    # Duplicate record_no for the same owner is rejected.
    res = await client.post(
        "/api/patients", json={"name": "李四", "record_no": "A001"}, headers=headers
    )
    assert res.status_code == 409

    # Fuzzy substring search on name and record_no.
    for q in ("张", "A00"):
        res = await client.get(f"/api/patients?q={q}", headers=headers)
        assert res.json()["total"] == 1

    res = await client.post(
        f"/api/patients/{patient['id']}/charts",
        json={
            "chart_date": "2026-12-19",
            "data": {"teeth": {}},
            "bone_loss_percent": 30,
            "smoking": "light",
            "systemic": "none",
        },
        headers=headers,
    )
    assert res.status_code == 201, res.text
    chart = res.json()
    assert chart["bone_loss_percent"] == 30

    # New chart inherits PRA inputs from the latest chart.
    res = await client.post(
        f"/api/patients/{patient['id']}/charts",
        json={"chart_date": "2026-12-20", "copy_from_chart_id": chart["id"]},
        headers=headers,
    )
    assert res.status_code == 201, res.text
    chart2 = res.json()
    assert chart2["smoking"] == "light" and chart2["bone_loss_percent"] == 30

    assert chart["visible_items"] is None
    res = await client.put(
        f"/api/charts/{chart2['id']}",
        json={"bone_loss_percent": None, "smoking": "none", "visible_items": ["pd", "bop"]},
        headers=headers,
    )
    assert res.status_code == 200
    assert res.json()["bone_loss_percent"] is None
    assert res.json()["visible_items"] == ["pd", "bop"]
    res = await client.put(
        f"/api/charts/{chart2['id']}", json={"visible_items": []}, headers=headers
    )
    assert res.status_code == 422

    res = await client.get(f"/api/patients/{patient['id']}", headers=headers)
    assert len(res.json()["charts"]) == 2

    # Soft delete: chart disappears from reads.
    res = await client.delete(f"/api/charts/{chart2['id']}", headers=headers)
    assert res.json() == {"deleted": True}
    res = await client.get(f"/api/charts/{chart2['id']}", headers=headers)
    assert res.status_code == 404


async def test_owner_isolation(client, mail_codes):
    await register_user(client, mail_codes, "bob", "bob@example.com")
    bob = auth(await login(client, "bob", USER_PW))
    alice = auth(await login(client, "alice", USER_PW))

    res = await client.get("/api/patients", headers=alice)
    patient_id = res.json()["items"][0]["id"]
    # Bob cannot see or touch Alice's patient; same 404 as missing.
    assert (await client.get(f"/api/patients/{patient_id}", headers=bob)).status_code == 404
    assert (
        await client.put(f"/api/patients/{patient_id}", json={"name": "x"}, headers=bob)
    ).status_code == 404
    assert (await client.delete(f"/api/patients/{patient_id}", headers=bob)).status_code == 404
    assert (await client.get("/api/patients", headers=bob)).json()["total"] == 0
    # Same record_no under a different owner is fine.
    res = await client.post(
        "/api/patients", json={"name": "王五", "record_no": "A001"}, headers=bob
    )
    assert res.status_code == 201


async def test_registration_switches_and_approval(client, mail_codes):
    admin = auth(await login(client, "admin", ADMIN_PW))

    # Approval on: new user is pending and cannot log in until approved.
    res = await client.put(
        "/api/admin/settings", json={"requireApproval": True}, headers=admin
    )
    assert res.json()["requireApproval"] is True
    user = await register_user(client, mail_codes, "carol", "carol@example.com")
    assert user["approval_status"] == "pending"
    res = await client.post(
        "/api/v1/auth/login", data={"username": "carol", "password": USER_PW}
    )
    assert res.status_code in (401, 403)

    res = await client.get(
        "/api/v1/admin/account/users?approval_status=pending", headers=admin
    )
    assert res.status_code == 200, res.text
    assert any(u["username"] == "carol" for u in res.json())

    res = await client.patch(
        f"/api/v1/admin/account/users/{user['id']}/approval",
        json={"status": "approved"},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    await login(client, "carol", USER_PW)

    # Registration closed: before_register hook blocks sign-up.
    await client.put(
        "/api/admin/settings",
        json={"requireApproval": False, "allowRegister": False},
        headers=admin,
    )
    res = await client.post(
        "/api/v1/auth/send-code", json={"email": "dave@example.com", "purpose": "register"}
    )
    if res.status_code == 200:
        code = mail_codes[("dave@example.com", "register")]
        res = await client.post(
            "/api/v1/auth/register",
            json={
                "username": "dave",
                "email": "dave@example.com",
                "password": USER_PW,
                "code": code,
            },
        )
    assert res.status_code == 403, res.text
    await client.put("/api/admin/settings", json={"allowRegister": True}, headers=admin)


async def test_admin_reset_password_and_disable(client, mail_codes):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.get("/api/v1/admin/account/users", headers=admin)
    bob = next(u for u in res.json() if u["username"] == "bob")

    res = await client.post(
        f"/api/admin/users/{bob['id']}/reset-password",
        json={"password": "NewPass1!"},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    await login(client, "bob", "NewPass1!")

    res = await client.patch(
        f"/api/v1/admin/account/users/{bob['id']}",
        json={"is_active": False},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    res = await client.post(
        "/api/v1/auth/login", data={"username": "bob", "password": "NewPass1!"}
    )
    assert res.status_code in (401, 403)


async def test_change_password(client):
    token = await login(client, "carol", USER_PW)
    res = await client.post(
        "/api/v1/auth/change-password",
        json={"old_password": USER_PW, "new_password": "CarolNew1!"},
        headers=auth(token),
    )
    assert res.status_code == 200, res.text
    await login(client, "carol", "CarolNew1!")


async def test_sync_fields_advance(client):
    """version/server_seq move on writes; deleted rows stay as tombstones."""
    from sqlalchemy import select

    from app.db import async_session_maker
    from app.models import Patient, SyncOwnerCounter

    alice = auth(await login(client, "alice", USER_PW))
    res = await client.post("/api/patients", json={"name": "赵六"}, headers=alice)
    patient = res.json()
    async with async_session_maker() as db:
        row = await db.scalar(select(Patient).where(Patient.name == "赵六"))
        v1, s1 = row.version, row.server_seq
        counter = await db.get(SyncOwnerCounter, row.owner_id)
        assert counter is not None and counter.current_seq == s1
    await client.put(f"/api/patients/{patient['id']}", json={"name": "赵六六"}, headers=alice)
    async with async_session_maker() as db:
        row = await db.scalar(select(Patient).where(Patient.name == "赵六六"))
        s2 = row.server_seq
        counter = await db.get(SyncOwnerCounter, row.owner_id)
        assert row.version == v1 + 1 and s2 > s1
        assert counter.current_seq == s2
    await client.delete(f"/api/patients/{patient['id']}", headers=alice)
    async with async_session_maker() as db:
        row = await db.scalar(select(Patient).where(Patient.name == "赵六六"))
        assert row.deleted_at is not None
        counter = await db.get(SyncOwnerCounter, row.owner_id)
        assert row.server_seq > s2
        assert counter.current_seq == row.server_seq
