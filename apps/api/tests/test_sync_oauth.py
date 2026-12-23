"""Integration tests for Desktop Sync Phase 2 (OAuth/PKCE, tokens, devices, hooks)."""

from __future__ import annotations

import base64
import hashlib
import html
import re
import secrets
import uuid
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.config import settings
from app.db import async_session_maker
from app.models import OAuthAuthCode, SyncDevice, SyncRefreshToken
from app.sync_auth import _validate_sync_token, require_sync_scope
from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"
CLIENT_ID = "perio-chart-desktop"
REDIRECT_URI = "http://127.0.0.1:43210/callback"


@pytest.fixture
def sync_on(monkeypatch):
    """Enable SYNC_ENABLED dynamically for one test and restore afterwards."""
    monkeypatch.setattr(settings, "SYNC_ENABLED", True)
    return settings


def _pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest())
        .rstrip(b"=")
        .decode("ascii")
    )
    return verifier, challenge


def _extract_hidden(html_text: str, name: str) -> str:
    m = re.search(rf'name="{re.escape(name)}"\s+value="([^"]*)"', html_text)
    assert m is not None, f"hidden input {name!r} not found in HTML"
    return html.unescape(m.group(1))


async def _fresh_client() -> AsyncClient:
    from app.main import app

    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def _register(_client: AsyncClient, _mail_codes, username: str, email: str) -> dict:
    """Create an approved local user directly to avoid send-code IP rate limits."""
    from account_kit.models import User
    from account_kit.security import hash_password

    uid = uuid.uuid4()
    async with async_session_maker() as db:
        db.add(
            User(
                id=uid,
                username=username,
                email=email,
                hashed_password=hash_password(USER_PW),
                role="user",
                is_active=True,
                approval_status="approved",
                password_set=True,
            )
        )
        await db.commit()
    return {"id": str(uid), "username": username, "email": email, "approval_status": "approved"}


async def _oauth_bind_device(
    mail_codes,
    *,
    username: str,
    password: str = USER_PW,
    device_id: str | None = None,
    scope: str = "sync:read sync:write",
    state: str | None = None,
    device_name: str = "Test Desktop",
    platform: str = "linux",
    app_version: str = "1.0.0",
) -> tuple[dict, str, str, str]:
    """Run full authorize -> session -> confirm -> token flow.

    Returns (token_response_json, verifier, state, web_token).
    """
    verifier, challenge = _pkce_pair()
    state = state or secrets.token_urlsafe(24)
    device_id = device_id or str(uuid.uuid4())
    async with await _fresh_client() as c:
        web_token = await login(c, username, password)
        sess_res = await c.post("/api/v1/oauth/session", headers=auth(web_token))
        assert sess_res.status_code == 200, sess_res.text

        auth_res = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": scope,
            },
        )
        assert auth_res.status_code == 200, auth_res.text
        csrf = _extract_hidden(auth_res.text, "csrf_token")

        confirm_res = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": scope,
                "decision": "approve",
            },
            follow_redirects=False,
        )
        assert confirm_res.status_code == 302, confirm_res.text
        loc = urlparse(confirm_res.headers["location"])
        qs = parse_qs(loc.query)
        assert qs["state"][0] == state
        code = qs["code"][0]

        tok_res = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": device_id,
                "device_name": device_name,
                "platform": platform,
                "app_version": app_version,
            },
        )
        assert tok_res.status_code == 200, tok_res.text
        assert tok_res.headers.get("cache-control") == "no-store"
        return tok_res.json(), verifier, state, web_token


async def test_sync_disabled_returns_503(client, monkeypatch):
    monkeypatch.setattr(settings, "SYNC_ENABLED", False)
    _, challenge = _pkce_pair()
    checks = [
        ("POST", "/api/v1/oauth/session", {}),
        (
            "GET",
            "/api/v1/oauth/authorize",
            {
                "params": {
                    "response_type": "code",
                    "client_id": CLIENT_ID,
                    "redirect_uri": REDIRECT_URI,
                    "code_challenge": challenge,
                    "code_challenge_method": "S256",
                    "state": "a" * 24,
                }
            },
        ),
        ("POST", "/api/v1/oauth/authorize/confirm", {"data": {}}),
        ("POST", "/api/v1/oauth/token", {"data": {"grant_type": "refresh_token"}}),
        ("POST", "/api/v1/oauth/revoke", {"data": {"token": "unknown"}}),
        ("GET", "/api/v1/sync/devices", {}),
        ("DELETE", f"/api/v1/sync/devices/{uuid.uuid4()}", {}),
        ("POST", "/api/v1/sync/devices/revoke-all", {}),
    ]
    for method, path, kwargs in checks:
        res = await client.request(method, path, **kwargs)
        assert res.status_code == 503, f"{method} {path}: {res.status_code} {res.text}"
        assert res.json()["detail"]["code"] == "SYNC_DISABLED"


async def test_full_auth_code_pkce_flow_and_headers(sync_on, mail_codes):
    uname = f"syncu_{uuid.uuid4().hex[:8]}"
    email = f"{uname}@example.com"
    verifier, challenge = _pkce_pair()
    state = "state_with_special_+/=_" + secrets.token_urlsafe(16)
    device_id = str(uuid.uuid4())

    async with await _fresh_client() as c:
        await _register(c, mail_codes, uname, email)

        # 1. No cookie -> minimal login HTML with inline JS CSP.
        login_page = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
            },
        )
        assert login_page.status_code == 200
        assert "/api/v1/auth/login" in login_page.text
        assert "/api/v1/oauth/session" in login_page.text
        assert "428" in login_page.text
        assert "script-src 'unsafe-inline'" in login_page.headers["content-security-policy"]
        assert login_page.headers["cache-control"] == "no-store"
        assert login_page.headers["x-frame-options"] == "DENY"

        # 2. Login via existing auth endpoint -> POST /api/v1/oauth/session.
        web_token = await login(c, uname, USER_PW)
        # Under X-Forwarded-Proto: https, the cookie must carry Secure.
        sess_https = await c.post(
            "/api/v1/oauth/session",
            headers={**auth(web_token), "X-Forwarded-Proto": "https"},
        )
        assert sess_https.status_code == 200
        set_cookie_https = sess_https.headers["set-cookie"]
        assert "perio_oauth_sid=" in set_cookie_https
        assert "HttpOnly" in set_cookie_https
        assert "SameSite=lax" in set_cookie_https or "SameSite=Lax" in set_cookie_https
        assert "Path=/api/v1/oauth" in set_cookie_https
        assert "Max-Age=600" in set_cookie_https
        assert "Secure" in set_cookie_https

        # Over plain http://test, re-issue without Secure so httpx sends it back.
        c.cookies.clear()
        sess_res = await c.post("/api/v1/oauth/session", headers=auth(web_token))
        assert sess_res.status_code == 200
        assert "Secure" not in sess_res.headers["set-cookie"]

        # 3. GET authorize now renders confirmation page with static CSP.
        confirm_page = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
            },
        )
        assert confirm_page.status_code == 200
        assert uname in confirm_page.text
        assert email in confirm_page.text
        assert "sync:read" in confirm_page.text
        assert "sync:write" in confirm_page.text
        csp = confirm_page.headers["content-security-policy"]
        assert "default-src 'none'" in csp
        assert "script-src" not in csp
        # Browsers enforce form-action across the redirect chain: without
        # the loopback origin the 302 to the desktop callback is blocked.
        assert "form-action 'self' http://127.0.0.1:43210" in csp
        assert confirm_page.headers["x-frame-options"] == "DENY"
        csrf = _extract_hidden(confirm_page.text, "csrf_token")

        # 4. Wrong CSRF is rejected with 403.
        bad_csrf = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": "wrong-csrf-token-value",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "approve",
            },
            follow_redirects=False,
        )
        assert bad_csrf.status_code == 403

        # 5. Approve -> 302 with code & exact state.
        confirm_res = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "approve",
            },
            follow_redirects=False,
        )
        assert confirm_res.status_code == 302
        parsed = urlparse(confirm_res.headers["location"])
        assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == REDIRECT_URI
        qs = parse_qs(parsed.query)
        assert qs["state"][0] == state
        code = qs["code"][0]

        # 6. Exchange code -> tokens + user + device_id.
        tok_res = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": device_id,
                "device_name": "Clinic PC",
                "platform": "linux",
                "app_version": "0.1.0",
            },
        )
        assert tok_res.status_code == 200, tok_res.text
        body = tok_res.json()
        assert body["token_type"] == "Bearer"
        assert body["expires_in"] == 900
        assert body["device_id"] == device_id
        assert body["user"]["username"] == uname
        assert body["user"]["email"] == email
        assert body["access_token"]
        assert body["refresh_token"]

        # 7. Replay of used code is rejected.
        replay = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": device_id,
            },
        )
        assert replay.status_code == 400
        assert replay.json()["error"] == "invalid_grant"


async def test_authorize_deny_and_switch_account(sync_on, mail_codes):
    uname = f"deny_{uuid.uuid4().hex[:8]}"
    verifier, challenge = _pkce_pair()
    state = "deny-state-" + secrets.token_urlsafe(16)
    async with await _fresh_client() as c:
        await _register(c, mail_codes, uname, f"{uname}@example.com")
        web_token = await login(c, uname, USER_PW)
        await c.post("/api/v1/oauth/session", headers=auth(web_token))

        page = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
            },
        )
        csrf = _extract_hidden(page.text, "csrf_token")
        deny = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "deny",
            },
            follow_redirects=False,
        )
        assert deny.status_code == 302
        qs = parse_qs(urlparse(deny.headers["location"]).query)
        assert qs["error"][0] == "access_denied"
        assert qs["state"][0] == state

        # Switch account clears cookie and redirects back to authorize.
        await c.post("/api/v1/oauth/session", headers=auth(web_token))
        page2 = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
            },
        )
        csrf2 = _extract_hidden(page2.text, "csrf_token")
        sw = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf2,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "switch",
            },
            follow_redirects=False,
        )
        assert sw.status_code == 303
        assert sw.headers["location"].startswith("/api/v1/oauth/authorize?")


async def test_invalid_redirect_uri_and_plain_pkce_rejected(sync_on):
    _, challenge = _pkce_pair()
    bad_cases = [
        {"redirect_uri": "http://localhost:43210/callback"},
        {"redirect_uri": "https://127.0.0.1:43210/callback"},
        {"redirect_uri": "http://127.0.0.1:43210/callback?foo=bar"},
        {"redirect_uri": "http://127.0.0.1:43210/other"},
        {"redirect_uri": "http://[::1]:43210/callback"},
        {"redirect_uri": "http://0.0.0.0:43210/callback"},
        {"code_challenge_method": "plain"},
        {"code_challenge_method": ""},
        {"client_id": "unknown-client"},
        {"response_type": "token"},
        {"state": "short"},
    ]
    async with await _fresh_client() as c:
        for override in bad_cases:
            params = {
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": "s" * 24,
            }
            params.update(override)
            res = await c.get("/api/v1/oauth/authorize", params=params, follow_redirects=False)
            assert res.status_code == 400, f"{override}: {res.status_code}"
            assert "location" not in res.headers
            assert "text/html" in res.headers["content-type"]
            assert "script-src" not in res.headers["content-security-policy"]


async def test_pkce_wrong_verifier_consumes_code(sync_on, mail_codes):
    uname = f"pkce_{uuid.uuid4().hex[:8]}"
    verifier, challenge = _pkce_pair()
    state = "pkce-state-" + secrets.token_urlsafe(16)
    async with await _fresh_client() as c:
        await _register(c, mail_codes, uname, f"{uname}@example.com")
        web_token = await login(c, uname, USER_PW)
        await c.post("/api/v1/oauth/session", headers=auth(web_token))
        page = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
            },
        )
        csrf = _extract_hidden(page.text, "csrf_token")
        confirm = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "approve",
            },
            follow_redirects=False,
        )
        code = parse_qs(urlparse(confirm.headers["location"]).query)["code"][0]

        # Wrong verifier fails AND consumes the code.
        wrong_verifier = secrets.token_urlsafe(48)
        r1 = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": wrong_verifier,
                "device_id": str(uuid.uuid4()),
            },
        )
        assert r1.status_code == 400
        assert r1.json()["error"] == "invalid_grant"

        # Now even the CORRECT verifier fails because the code was burned.
        r2 = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": str(uuid.uuid4()),
            },
        )
        assert r2.status_code == 400
        assert r2.json()["error"] == "invalid_grant"

        async with async_session_maker() as db:
            code_hash = hashlib.sha256(("oauth-code:" + code).encode("utf-8")).hexdigest()
            row = await db.get(OAuthAuthCode, code_hash)
            assert row is not None and row.used_at is not None


async def test_refresh_grace_window_and_reuse_detection(sync_on, mail_codes):
    uname = f"rt_{uuid.uuid4().hex[:8]}"
    async with await _fresh_client() as c:
        await _register(c, mail_codes, uname, f"{uname}@example.com")

    tok1, _, _, _ = await _oauth_bind_device(mail_codes, username=uname)
    req_id_1 = str(uuid.uuid4())

    async with await _fresh_client() as c:
        # Normal rotation with refresh_request_id.
        r1 = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok1["refresh_token"],
                "client_id": CLIENT_ID,
                "device_id": tok1["device_id"],
                "refresh_request_id": req_id_1,
            },
        )
        assert r1.status_code == 200, r1.text
        tok2 = r1.json()
        assert tok2["refresh_token"] != tok1["refresh_token"]

        # DB must not store plaintext refresh token or plaintext grace response.
        old_hash = hashlib.sha256(("sync-rt:" + tok1["refresh_token"]).encode()).hexdigest()
        async with async_session_maker() as db:
            old_row = await db.scalar(
                select(SyncRefreshToken).where(SyncRefreshToken.token_hash == old_hash)
            )
            assert old_row is not None
            assert old_row.grace_response_enc is not None
            assert tok2["refresh_token"] not in old_row.grace_response_enc
            assert tok2["access_token"] not in old_row.grace_response_enc

        # Grace window retry with SAME refresh_request_id returns identical pair.
        r_grace = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok1["refresh_token"],
                "client_id": CLIENT_ID,
                "device_id": tok1["device_id"],
                "refresh_request_id": req_id_1,
            },
        )
        assert r_grace.status_code == 200, r_grace.text
        assert r_grace.json()["refresh_token"] == tok2["refresh_token"]
        assert r_grace.json()["access_token"] == tok2["access_token"]

        # Reuse with DIFFERENT refresh_request_id triggers family + device revoke.
        r_reuse = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok1["refresh_token"],
                "client_id": CLIENT_ID,
                "device_id": tok1["device_id"],
                "refresh_request_id": str(uuid.uuid4()),
            },
        )
        assert r_reuse.status_code == 400
        assert r_reuse.json()["error"] == "invalid_grant"

        # New refresh token is now also invalidated.
        r_after = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok2["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert r_after.status_code == 400

        async with async_session_maker() as db:
            dev = await db.get(SyncDevice, uuid.UUID(tok1["device_id"]))
            assert dev is not None and dev.revoked_reason == "reuse_detected"

    # Also verify reuse WITHOUT refresh_request_id revokes family + device.
    tok_a, _, _, _ = await _oauth_bind_device(mail_codes, username=uname)
    async with await _fresh_client() as c:
        ra1 = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok_a["refresh_token"],
                "client_id": CLIENT_ID,
                "refresh_request_id": str(uuid.uuid4()),
            },
        )
        assert ra1.status_code == 200
        tok_b = ra1.json()
        ra_no_id = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok_a["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert ra_no_id.status_code == 400
        ra_b = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok_b["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert ra_b.status_code == 400


async def test_device_anti_squatting_and_management(sync_on, mail_codes):
    u1 = f"dev1_{uuid.uuid4().hex[:8]}"
    u2 = f"dev2_{uuid.uuid4().hex[:8]}"
    shared_dev = str(uuid.uuid4())
    async with await _fresh_client() as c:
        await _register(c, mail_codes, u1, f"{u1}@example.com")
        await _register(c, mail_codes, u2, f"{u2}@example.com")

    tok1, _, _, web1 = await _oauth_bind_device(mail_codes, username=u1, device_id=shared_dev)

    # Same owner re-bind while active updates metadata.
    tok1_re, _, _, _ = await _oauth_bind_device(
        mail_codes, username=u1, device_id=shared_dev, device_name="Renamed PC"
    )
    assert tok1_re["device_id"] == shared_dev

    # Different owner trying to squat shared_dev is rejected.
    verifier, challenge = _pkce_pair()
    state = "squat-state-" + secrets.token_urlsafe(16)
    async with await _fresh_client() as c:
        web2 = await login(c, u2, USER_PW)
        await c.post("/api/v1/oauth/session", headers=auth(web2))
        page = await c.get(
            "/api/v1/oauth/authorize",
            params={
                "response_type": "code",
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
            },
        )
        csrf = _extract_hidden(page.text, "csrf_token")
        confirm = await c.post(
            "/api/v1/oauth/authorize/confirm",
            data={
                "csrf_token": csrf,
                "client_id": CLIENT_ID,
                "redirect_uri": REDIRECT_URI,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "state": state,
                "scope": "sync:read sync:write",
                "decision": "approve",
            },
            follow_redirects=False,
        )
        code = parse_qs(urlparse(confirm.headers["location"]).query)["code"][0]
        squat = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": REDIRECT_URI,
                "client_id": CLIENT_ID,
                "code_verifier": verifier,
                "device_id": shared_dev,
            },
        )
        assert squat.status_code == 400
        assert squat.json()["error"] == "invalid_request"
        assert "DEVICE_ID_CONFLICT" in squat.json()["error_description"]

        # List devices for u1 shows renamed device; u2 cannot delete it.
        listed = await c.get("/api/v1/sync/devices", headers=auth(web1))
        assert listed.status_code == 200
        assert any(d["id"] == shared_dev and d["device_name"] == "Renamed PC" for d in listed.json()["items"])
        other_del = await c.delete(f"/api/v1/sync/devices/{shared_dev}", headers=auth(web2))
        assert other_del.status_code == 404

        # Owner deletes device -> sync access token rejected with 401 DEVICE_REVOKED and refresh fails.
        own_del = await c.delete(f"/api/v1/sync/devices/{shared_dev}", headers=auth(web1))
        assert own_del.status_code == 200
        async with async_session_maker() as db:
            with pytest.raises(HTTPException) as exc_info:
                await _validate_sync_token(db, tok1["access_token"])
            assert exc_info.value.status_code == 401
            assert exc_info.value.detail["code"] == "DEVICE_REVOKED"

        rt_res = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok1_re["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert rt_res.status_code == 400


async def test_oauth_revoke_rfc7009_and_token_isolation(sync_on, mail_codes):
    uname = f"iso_{uuid.uuid4().hex[:8]}"
    async with await _fresh_client() as c:
        await _register(c, mail_codes, uname, f"{uname}@example.com")

    tok, _, _, web_token = await _oauth_bind_device(
        mail_codes, username=uname, scope="sync:read"
    )
    async with await _fresh_client() as c:
        # Bidirectional token isolation: sync_access cannot call web APIs.
        assert (await c.get("/api/patients", headers=auth(tok["access_token"]))).status_code == 401
        assert (await c.get("/api/v1/sync/devices", headers=auth(tok["access_token"]))).status_code == 401

        # Web JWT cannot pass get_sync_context.
        async with async_session_maker() as db:
            with pytest.raises(HTTPException) as exc_info:
                await _validate_sync_token(db, web_token)
            assert exc_info.value.status_code == 401

            # Valid sync_access with only sync:read fails require_sync_scope("sync:write").
            ctx = await _validate_sync_token(db, tok["access_token"])
            assert ctx.scopes == frozenset({"sync:read"})
            write_dep = require_sync_scope("sync:write")
            with pytest.raises(HTTPException) as scope_exc:
                await write_dep(ctx=ctx)
            assert scope_exc.value.status_code == 403
            assert scope_exc.value.detail["code"] == "INSUFFICIENT_SCOPE"

        # RFC 7009: revoking unknown token still returns 200.
        unk = await c.post("/api/v1/oauth/revoke", data={"token": "nonexistent-refresh-token"})
        assert unk.status_code == 200
        assert unk.json() == {"revoked": True}

        # Revoking actual refresh token invalidates it and its device.
        rev = await c.post("/api/v1/oauth/revoke", data={"token": tok["refresh_token"]})
        assert rev.status_code == 200
        rt_after = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert rt_after.status_code == 400


async def test_logout_normal_vs_all_devices(sync_on, mail_codes):
    uname = f"lo_{uuid.uuid4().hex[:8]}"
    async with await _fresh_client() as c:
        await _register(c, mail_codes, uname, f"{uname}@example.com")

    tok, _, _, web_token = await _oauth_bind_device(mail_codes, username=uname)
    async with await _fresh_client() as c:
        # Normal web logout MUST NOT revoke desktop devices.
        r1 = await c.post("/api/v1/auth/logout", headers=auth(web_token), json={})
        assert r1.status_code == 200
        rt_ok = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert rt_ok.status_code == 200, rt_ok.text
        tok2 = rt_ok.json()

        # Logout all_devices MUST revoke desktop devices.
        r2 = await c.post(
            "/api/v1/auth/logout",
            headers=auth(web_token),
            json={"all_devices": True},
        )
        assert r2.status_code == 200
        rt_fail = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok2["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert rt_fail.status_code == 400
        async with async_session_maker() as db:
            dev = await db.get(SyncDevice, uuid.UUID(tok["device_id"]))
            assert dev is not None and dev.revoked_reason == "logout_all"


async def test_password_change_admin_reset_and_disable_revoke(sync_on, mail_codes):
    uname = f"sec_{uuid.uuid4().hex[:8]}"
    async with await _fresh_client() as c:
        user = await _register(c, mail_codes, uname, f"{uname}@example.com")
    uid = user["id"]

    # 1. account-kit change-password revokes desktop refresh.
    tok1, _, _, web1 = await _oauth_bind_device(mail_codes, username=uname)
    new_pw1 = "NewPass111!"
    async with await _fresh_client() as c:
        cp = await c.post(
            "/api/v1/auth/change-password",
            json={"old_password": USER_PW, "new_password": new_pw1},
            headers=auth(web1),
        )
        assert cp.status_code == 200, cp.text
        r = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok1["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert r.status_code == 400
    async with async_session_maker() as db:
        dev = await db.get(SyncDevice, uuid.UUID(tok1["device_id"]))
        assert dev is not None and dev.revoked_reason == "password_changed"

    # 2. Host admin reset-password revokes desktop refresh.
    tok2, _, _, _ = await _oauth_bind_device(mail_codes, username=uname, password=new_pw1)
    new_pw2 = "NewPass222!"
    async with await _fresh_client() as c:
        admin_tok = await login(c, "admin", ADMIN_PW)
        rp = await c.post(
            f"/api/admin/users/{uid}/reset-password",
            json={"password": new_pw2},
            headers=auth(admin_tok),
        )
        assert rp.status_code == 200, rp.text
        r = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok2["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert r.status_code == 400
    async with async_session_maker() as db:
        dev = await db.get(SyncDevice, uuid.UUID(tok2["device_id"]))
        assert dev is not None and dev.revoked_reason == "password_changed"

    # 3. Admin disabling user revokes desktop refresh.
    tok3, _, _, _ = await _oauth_bind_device(mail_codes, username=uname, password=new_pw2)
    async with await _fresh_client() as c:
        admin_tok = await login(c, "admin", ADMIN_PW)
        dis = await c.patch(
            f"/api/v1/admin/account/users/{uid}",
            json={"is_active": False},
            headers=auth(admin_tok),
        )
        assert dis.status_code == 200, dis.text
        r = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok3["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert r.status_code == 400
    async with async_session_maker() as db:
        dev = await db.get(SyncDevice, uuid.UUID(tok3["device_id"]))
        assert dev is not None and dev.revoked_reason == "account_disabled"


async def test_approval_change_and_on_deleted_hook(sync_on, mail_codes):
    from account_kit.service import get_user_by_id
    from app.account_kit_host import _on_deleted

    uname = f"appr_{uuid.uuid4().hex[:8]}"
    async with await _fresh_client() as c:
        user = await _register(c, mail_codes, uname, f"{uname}@example.com")
    uid = user["id"]

    # Admin changing approval_status away from approved revokes desktop devices.
    tok1, _, _, _ = await _oauth_bind_device(mail_codes, username=uname)
    async with await _fresh_client() as c:
        admin_tok = await login(c, "admin", ADMIN_PW)
        res = await c.patch(
            f"/api/v1/admin/account/users/{uid}",
            json={"approval_status": "rejected"},
            headers=auth(admin_tok),
        )
        assert res.status_code == 200, res.text
        r = await c.post(
            "/api/v1/oauth/token",
            data={
                "grant_type": "refresh_token",
                "refresh_token": tok1["refresh_token"],
                "client_id": CLIENT_ID,
            },
        )
        assert r.status_code == 400
    async with async_session_maker() as db:
        dev = await db.get(SyncDevice, uuid.UUID(tok1["device_id"]))
        assert dev is not None and dev.revoked_reason == "account_disabled"

    # Re-approve, bind again, and verify _on_deleted revokes on the passed session
    # without committing it itself.
    async with await _fresh_client() as c:
        admin_tok = await login(c, "admin", ADMIN_PW)
        res = await c.patch(
            f"/api/v1/admin/account/users/{uid}",
            json={"approval_status": "approved"},
            headers=auth(admin_tok),
        )
        assert res.status_code == 200, res.text

    tok2, _, _, _ = await _oauth_bind_device(mail_codes, username=uname)
    async with async_session_maker() as db:
        u_obj = await get_user_by_id(db, uuid.UUID(uid))
        await _on_deleted(db, u_obj)
        # Verify rollback undoes the write (proves _on_deleted did not commit).
        await db.rollback()
        dev_after_rb = await db.get(SyncDevice, uuid.UUID(tok2["device_id"]))
        assert dev_after_rb is not None and dev_after_rb.revoked_at is None
        # Verify commit persists the revocation (re-fetch after rollback expired u_obj).
        u_obj = await get_user_by_id(db, uuid.UUID(uid))
        await _on_deleted(db, u_obj)
        await db.commit()
    async with async_session_maker() as db:
        dev = await db.get(SyncDevice, uuid.UUID(tok2["device_id"]))
        assert dev is not None and dev.revoked_reason == "account_deleted"

