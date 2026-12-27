"""Admin console + role-domain separation.

Admins only reach /admin/ and admin APIs; normal users only the
workbench. Desktop exchange codes are standalone+loopback only.
"""

from __future__ import annotations

import asyncio

import pytest

from app.config import settings
from app.role_guard import safe_next
from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"


def test_safe_next_domains():
    assert safe_next("/admin/users", is_admin=True) == "/admin/users"
    assert safe_next("/app/", is_admin=True) == "/admin/"
    assert safe_next("https://evil.example/admin/", is_admin=True) == "/admin/"
    assert safe_next("//evil.example", is_admin=True) == "/admin/"
    assert safe_next("/\\evil", is_admin=False) == "/app/"
    assert safe_next("/app/charts", is_admin=False) == "/app/charts"
    assert safe_next("/admin/", is_admin=False) == "/app/"
    assert safe_next(None, is_admin=True) == "/admin/"


async def _register(client, mail_codes, username, email):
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


async def test_admin_forbidden_from_workbench(client, monkeypatch):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.get("/api/patients", headers=admin)
    assert res.status_code == 403, res.text
    assert res.json()["detail"]["code"] == "ADMIN_WORKBENCH_FORBIDDEN"
    res = await client.post("/api/patients", json={"name": "x"}, headers=admin)
    assert res.status_code == 403

    monkeypatch.setattr(settings, "SYNC_ENABLED", True)
    # Desktop OAuth session exchange refuses admins.
    res = await client.post("/api/v1/oauth/session", headers=admin)
    assert res.status_code == 403, res.text
    # Sync device management is workbench-domain too.
    res = await client.get("/api/v1/sync/devices", headers=admin)
    assert res.status_code == 403
    # A sync access token minted for the admin is refused at the gate.
    from account_kit.models import User
    from sqlalchemy import select

    from app.db import async_session_maker
    from app.sync_auth import issue_sync_access_token
    import uuid

    async with async_session_maker() as db:
        admin_user = (
            await db.execute(select(User).where(User.is_admin.is_(True)))
        ).scalars().first()
    token, _ = issue_sync_access_token(
        owner_id=admin_user.id, device_id=uuid.uuid4(),
        scope="sync:read sync:write",
    )
    res = await client.get("/api/v1/sync/preflight", headers=auth(token))
    assert res.status_code == 403, res.text


async def test_normal_user_forbidden_from_admin(client, mail_codes):
    await _register(client, mail_codes, "consoleuser", "consoleuser@example.com")
    user = auth(await login(client, "consoleuser", USER_PW))
    for method, path in [
        ("GET", "/api/admin/settings"),
        ("GET", "/api/admin/status"),
        ("GET", "/api/v1/admin/account/users"),
    ]:
        res = await client.request(method, path, headers=user)
        assert res.status_code == 403, (path, res.text)
    res = await client.post(
        "/api/admin/users",
        json={"username": "nope", "email": "nope@example.com",
              "password": "NopePass1!"},
        headers=user,
    )
    assert res.status_code == 403
    # The shell loads but reports the non-admin user; APIs stay 403.
    res = await client.get("/api/admin/meta", headers=user)
    assert res.json()["user"]["is_admin"] is False
    res = await client.get("/admin/")
    assert res.status_code == 200
    assert "管理界面" in res.text


async def test_admin_session_cookie_and_next(client):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.post(
        "/api/admin/session", json={"next": "/app/"}, headers=admin
    )
    assert res.status_code == 200, res.text
    assert res.json()["next"] == "/admin/"  # cross-domain next refused
    cookie = res.headers.get("set-cookie", "")
    assert "perio_admin_session=" in cookie
    assert "HttpOnly" in cookie

    # Cookie alone (no Bearer) reaches admin APIs.
    res = await client.get("/api/admin/status")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["mode"] == "web"
    assert body["users"]["admins"] == 1
    assert body["database"]["ok"] is True
    assert "errorLogs" in body

    # Cookie-authenticated mutations need the CSRF header.
    res = await client.put("/api/admin/settings", json={})
    assert res.status_code == 403
    assert res.json()["detail"]["code"] == "CSRF_CHECK_FAILED"
    res = await client.put(
        "/api/admin/settings", json={}, headers={"X-Perio-Admin": "1"}
    )
    assert res.status_code == 200, res.text

    res = await client.request(
        "DELETE", "/api/admin/session", headers={"X-Perio-Admin": "1"}
    )
    assert res.status_code == 200


async def test_desktop_exchange_loopback_only(client, monkeypatch):
    # Web mode: the channel does not exist.
    monkeypatch.setattr(settings, "PERIO_STANDALONE", False)
    res = await client.post(
        "/api/admin/desktop/code", headers={"Host": "127.0.0.1"}
    )
    assert res.status_code == 404

    monkeypatch.setattr(settings, "PERIO_STANDALONE", True)
    # Non-loopback Host (LAN / rebinding) is refused.
    res = await client.post(
        "/api/admin/desktop/code", headers={"Host": "192.168.1.10"}
    )
    assert res.status_code == 403

    res = await client.post(
        "/api/admin/desktop/code", headers={"Host": "127.0.0.1"}
    )
    assert res.status_code == 200, res.text
    code = res.json()["code"]
    res = await client.post(
        "/api/admin/desktop/exchange",
        json={"code": code},
        headers={"Host": "127.0.0.1"},
    )
    assert res.status_code == 200, res.text
    assert res.json()["user"]["is_admin"] is True
    assert "HttpOnly" in res.headers.get("set-cookie", "")
    # One-time: replaying the code fails.
    res = await client.post(
        "/api/admin/desktop/exchange",
        json={"code": code},
        headers={"Host": "127.0.0.1", "X-Perio-Admin": "1"},
    )
    assert res.status_code == 401
    # The exchanged cookie session works for admin APIs.
    res = await client.get("/api/admin/meta", headers={"Host": "127.0.0.1"})
    assert res.json()["mode"] == "desktop"
    assert res.json()["desktopExchangeAvailable"] is True
    await client.request(
        "DELETE", "/api/admin/session", headers={"X-Perio-Admin": "1"}
    )


async def test_admin_create_user_and_revoke_sessions(client):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.post(
        "/api/admin/users",
        json={"username": "createddoc", "email": "createddoc@example.com",
              "password": USER_PW, "full_name": "新建医生"},
        headers=admin,
    )
    assert res.status_code == 201, res.text
    created = res.json()
    assert created["is_admin"] is False
    assert created["approval_status"] == "approved"

    token = await login(client, "createddoc", USER_PW)
    res = await client.get("/api/patients", headers=auth(token))
    assert res.status_code == 200

    res = await client.post(
        f"/api/admin/users/{created['id']}/revoke-sessions",
        json={}, headers=admin,
    )
    assert res.status_code == 200, res.text
    res = await client.get("/api/patients", headers=auth(token))
    assert res.status_code == 401
    assert res.json()["detail"]["code"] == "SESSION_REVOKED"

    # A fresh login (next second, past the exp threshold) works again.
    await asyncio.sleep(1.1)
    token2 = await login(client, "createddoc", USER_PW)
    res = await client.get("/api/patients", headers=auth(token2))
    assert res.status_code == 200


async def test_last_admin_protected(client):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.get("/api/v1/admin/account/users", headers=admin)
    admin_row = next(u for u in res.json() if u["is_admin"])
    res = await client.patch(
        f"/api/v1/admin/account/users/{admin_row['id']}",
        json={"is_active": False}, headers=admin,
    )
    assert res.status_code == 400, res.text
    res = await client.patch(
        f"/api/v1/admin/account/users/{admin_row['id']}/approval",
        json={"status": "rejected", "reason": "x"}, headers=admin,
    )
    assert res.status_code == 400, res.text
    res = await client.post(
        f"/api/admin/users/{admin_row['id']}/reset-password",
        json={"password": "Whatever1!"}, headers=admin,
    )
    assert res.status_code == 400


async def test_settings_metadata_and_env_grey(client):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.get("/api/admin/settings", headers=admin)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["mode"] == "web"
    items = {i["key"]: i for i in body["items"]}
    assert items["syncEnabled"]["editable"] is True
    assert items["syncEnabled"]["apply"] == "immediate"
    assert items["syncChangelogRetentionDays"]["value"] == 90
    # Env-owned in web mode: greyed out and writes refused.
    assert items["emailCodeRequired"]["editable"] is False
    assert items["emailCodeRequired"]["envOverridden"] is True
    res = await client.put(
        "/api/admin/settings", json={"emailCodeRequired": False}, headers=admin
    )
    assert res.status_code == 400

    # Sync toggle applies immediately and persists in app_settings.
    res = await client.put(
        "/api/admin/settings", json={"syncEnabled": True}, headers=admin
    )
    assert res.json()["syncEnabled"] is True
    assert settings.SYNC_ENABLED is True
    res = await client.put(
        "/api/admin/settings", json={"syncEnabled": False}, headers=admin
    )
    assert res.json()["syncEnabled"] is False
    assert settings.SYNC_ENABLED is False
