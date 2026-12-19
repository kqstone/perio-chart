"""SSO relying-party tests with a mocked course IdP.

Discovery/token/userinfo/JWKS fetching is monkeypatched, but the
id_token is a real RS256 JWT signed with a locally generated RSA key
and verified through the production JWKS path. Database is the real
PostgreSQL from conftest; both Alembic chains (incl. 0002_sso) run.
"""

from __future__ import annotations

import base64
import hashlib
import time
from urllib.parse import parse_qs, urlsplit

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwt as jose_jwt

from app import sso_service
from app.config import settings
from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"
ISSUER = "https://idp.example.test"
CLIENT_ID = "perio"
REDIRECT_URI = "https://perio.example.test/app/sso/callback"

_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIVATE_PEM = _key.private_bytes(
    serialization.Encoding.PEM,
    serialization.PrivateFormat.PKCS8,
    serialization.NoEncryption(),
).decode()
_numbers = _key.public_key().public_numbers()


def _b64u(value: int) -> str:
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


JWKS = {
    "keys": [
        {
            "kty": "RSA",
            "kid": "test-key-1",
            "use": "sig",
            "alg": "RS256",
            "n": _b64u(_numbers.n),
            "e": _b64u(_numbers.e),
        }
    ]
}


class FakeIdP:
    """Issues authorization codes whose id_tokens carry chosen claims."""

    def __init__(self) -> None:
        self.codes: dict[str, dict] = {}
        self.exchange_calls: list[dict] = []

    def issue(self, code: str, *, nonce: str, sub: str, email: str, name: str = "") -> None:
        now = int(time.time())
        self.codes[code] = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "sub": sub,
            "email": email,
            "email_verified": True,
            "name": name,
            "nonce": nonce,
            "iat": now,
            "exp": now + 300,
        }

    async def discover(self, issuer: str) -> dict:
        assert issuer == ISSUER
        return {
            "issuer": ISSUER,
            # The real IdP advertises a POST API here; the RP must not
            # send the browser to it (authorize URL is issuer + path).
            "authorization_endpoint": f"{ISSUER}/api/v1/auth/sso/authorize",
            "token_endpoint": f"{ISSUER}/api/v1/auth/sso/token",
            "userinfo_endpoint": f"{ISSUER}/api/v1/auth/sso/userinfo",
            "jwks_uri": f"{ISSUER}/.well-known/jwks.json",
        }

    async def exchange(self, **kwargs) -> dict:
        self.exchange_calls.append(kwargs)
        claims = self.codes.pop(kwargs["code"], None)
        if claims is None:
            raise AssertionError(f"unknown code {kwargs['code']}")
        id_token = jose_jwt.encode(
            claims, _PRIVATE_PEM, algorithm="RS256", headers={"kid": "test-key-1"}
        )
        return {"access_token": "fake-access", "id_token": id_token, "token_type": "Bearer"}

    async def userinfo(self, **kwargs) -> dict:
        return {}

    async def jwks(self, doc: dict) -> dict:
        return JWKS


@pytest.fixture()
def idp(monkeypatch):
    fake = FakeIdP()
    monkeypatch.setattr(sso_service, "discover", fake.discover)
    monkeypatch.setattr(sso_service, "exchange_authorization_code", fake.exchange)
    monkeypatch.setattr(sso_service, "fetch_userinfo", fake.userinfo)
    monkeypatch.setattr(sso_service, "_fetch_jwks", fake.jwks)
    monkeypatch.setattr(settings, "SSO_ENABLED", True)
    monkeypatch.setattr(settings, "SSO_ISSUER", ISSUER)
    monkeypatch.setattr(settings, "SSO_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "SSO_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setattr(settings, "SSO_REDIRECT_URI", REDIRECT_URI)
    return fake


async def sso_finish(client, idp: FakeIdP, *, sub: str, email: str, name: str = ""):
    """Drive start -> callback finish; returns the finish response."""
    res = await client.post("/api/v1/auth/sso/start")
    assert res.status_code == 200, res.text
    url = res.json()["url"]
    parts = urlsplit(url)
    # Browser authorize page, never the discovery POST endpoint.
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{ISSUER}/sso/authorize"
    query = {k: v[0] for k, v in parse_qs(parts.query).items()}
    assert query["response_type"] == "code"
    assert query["client_id"] == CLIENT_ID
    assert query["redirect_uri"] == REDIRECT_URI
    assert query["code_challenge_method"] == "S256"
    code = f"code-{sub}-{len(idp.exchange_calls)}"
    idp.issue(code, nonce=query["nonce"], sub=sub, email=email, name=name)
    res = await client.post(
        "/api/v1/auth/sso/finish", json={"code": code, "state": query["state"]}
    )
    # PKCE: the verifier sent to the token endpoint hashes to the
    # challenge that was put in the authorize URL.
    verifier = idp.exchange_calls[-1]["code_verifier"]
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
    assert challenge == query["code_challenge"]
    return res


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


def error_code(res) -> str:
    body = res.json()
    if body.get("code"):
        return body["code"]
    detail = body.get("detail")
    if isinstance(detail, dict):
        return detail.get("code") or ""
    return str(detail or "")


async def test_sso_disabled_and_unconfigured_reject(client, monkeypatch):
    # Default: switch off.
    res = await client.get("/api/v1/auth/sso/status")
    assert res.status_code == 200
    assert res.json()["enabled"] is False
    for method, path, payload in [
        ("post", "/api/v1/auth/sso/start", None),
        ("post", "/api/v1/auth/sso/finish", {"code": "x", "state": "y"}),
        (
            "post",
            "/api/v1/auth/sso/bind-existing",
            {"bind_ticket": "x", "username": "u", "password": "p"},
        ),
        ("post", "/api/v1/auth/sso/create-account", {"bind_ticket": "x"}),
    ]:
        res = await getattr(client, method)(path, json=payload)
        assert res.status_code == 403, (path, res.text)
        assert error_code(res) == "SSO_DISABLED"
    # Switch on but secret missing: still disabled everywhere.
    monkeypatch.setattr(settings, "SSO_ENABLED", True)
    monkeypatch.setattr(settings, "SSO_ISSUER", ISSUER)
    monkeypatch.setattr(settings, "SSO_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "SSO_CLIENT_SECRET", "")
    monkeypatch.setattr(settings, "SSO_REDIRECT_URI", REDIRECT_URI)
    res = await client.get("/api/v1/auth/sso/status")
    assert res.json()["enabled"] is False
    res = await client.post("/api/v1/auth/sso/start")
    assert res.status_code == 503
    assert error_code(res) == "SSO_NOT_CONFIGURED"


async def test_first_login_bind_required_then_create_account(client, idp):
    res = await client.get("/api/v1/auth/sso/status")
    assert res.json() == {"enabled": True, "provider_name": "Gingiva"}

    res = await sso_finish(
        client, idp, sub="sub-new-1", email="new1@example.com", name="New One"
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "bind_required"
    assert body["has_email_conflict"] is False
    assert body["identity"]["email"] == "new1@example.com"
    ticket = body["bind_ticket"]

    # Create account: no email/image captcha involved.
    res = await client.post(
        "/api/v1/auth/sso/create-account", json={"bind_ticket": ticket}
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "ok"
    assert body["token_type"] == "bearer"
    me = await client.get("/api/v1/auth/me", headers=auth(body["access_token"]))
    assert me.status_code == 200, me.text
    assert me.json()["email"] == "new1@example.com"
    assert me.json()["is_admin"] is False

    # Ticket is one-shot.
    res = await client.post(
        "/api/v1/auth/sso/create-account", json={"bind_ticket": ticket}
    )
    assert res.status_code == 400
    assert error_code(res) == "SSO_BIND_TICKET_CONSUMED"

    # Second SSO login goes straight through (already bound).
    res = await sso_finish(client, idp, sub="sub-new-1", email="new1@example.com")
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "ok"
    assert res.json()["access_token"]


async def test_bind_existing_wrong_then_right_password(client, idp, mail_codes):
    await register_user(client, mail_codes, "bindme", "bindme@example.com")
    res = await sso_finish(client, idp, sub="sub-bind-1", email="bindme@example.com")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "bind_required"
    # Same email exists locally: flagged, but never silently merged.
    assert body["has_email_conflict"] is True
    ticket = body["bind_ticket"]

    # Creating a new account over the existing email is refused, and the
    # ticket survives so the user can switch to bind-existing.
    res = await client.post(
        "/api/v1/auth/sso/create-account", json={"bind_ticket": ticket}
    )
    assert res.status_code == 409, res.text
    assert error_code(res) == "SSO_EMAIL_CONFLICT"

    res = await client.post(
        "/api/v1/auth/sso/bind-existing",
        json={
            "bind_ticket": ticket,
            "username": "bindme@example.com",
            "password": "WrongPass1!",
        },
    )
    assert res.status_code == 401, res.text
    assert error_code(res) == "INVALID_CREDENTIALS"

    res = await client.post(
        "/api/v1/auth/sso/bind-existing",
        json={
            "bind_ticket": ticket,
            "username": "bindme@example.com",
            "password": USER_PW,
        },
    )
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "ok"
    me = await client.get(
        "/api/v1/auth/me", headers=auth(res.json()["access_token"])
    )
    assert me.json()["username"] == "bindme"

    # Bound now: direct login, no bind step.
    res = await sso_finish(client, idp, sub="sub-bind-1", email="bindme@example.com")
    assert res.json()["status"] == "ok"


async def test_admin_cannot_bind(client, idp):
    res = await sso_finish(
        client, idp, sub="sub-admin-1", email="admin@example.com"
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "bind_required"
    assert body["has_email_conflict"] is True
    res = await client.post(
        "/api/v1/auth/sso/bind-existing",
        json={
            "bind_ticket": body["bind_ticket"],
            "username": "admin",
            "password": ADMIN_PW,
        },
    )
    assert res.status_code == 403, res.text
    assert error_code(res) == "SSO_ADMIN_FORBIDDEN"


async def test_state_replay_rejected(client, idp):
    res = await client.post("/api/v1/auth/sso/start")
    query = {k: v[0] for k, v in parse_qs(urlsplit(res.json()["url"]).query).items()}
    idp.issue(
        "code-replay", nonce=query["nonce"], sub="sub-replay", email="replay@example.com"
    )
    payload = {"code": "code-replay", "state": query["state"]}
    res = await client.post("/api/v1/auth/sso/finish", json=payload)
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "bind_required"
    # Same state again: consumed, even with a fresh code.
    idp.issue(
        "code-replay-2", nonce=query["nonce"], sub="sub-replay", email="replay@example.com"
    )
    res = await client.post(
        "/api/v1/auth/sso/finish",
        json={"code": "code-replay-2", "state": query["state"]},
    )
    assert res.status_code == 400, res.text
    assert error_code(res) == "SSO_STATE_INVALID"
    # Unknown state likewise.
    res = await client.post(
        "/api/v1/auth/sso/finish", json={"code": "x", "state": "no-such-state"}
    )
    assert res.status_code == 400
    assert error_code(res) == "SSO_STATE_INVALID"


async def test_create_account_pending_under_approval(client, idp):
    admin = auth(await login(client, "admin", ADMIN_PW))
    res = await client.put(
        "/api/admin/settings", json={"requireApproval": True}, headers=admin
    )
    assert res.status_code == 200, res.text
    try:
        res = await sso_finish(
            client, idp, sub="sub-pending-1", email="pending1@example.com"
        )
        ticket = res.json()["bind_ticket"]
        res = await client.post(
            "/api/v1/auth/sso/create-account", json={"bind_ticket": ticket}
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["status"] == "pending"
        assert "access_token" not in body
        assert body["user"]["approval_status"] == "pending"
        user_id = body["user"]["id"]

        # Bound but pending: SSO login is gated, no token.
        res = await sso_finish(
            client, idp, sub="sub-pending-1", email="pending1@example.com"
        )
        assert res.status_code == 403, res.text
        assert error_code(res) == "ACCOUNT_PENDING"

        # After approval the same SSO identity logs straight in.
        res = await client.patch(
            f"/api/v1/admin/account/users/{user_id}/approval",
            json={"status": "approved"},
            headers=admin,
        )
        assert res.status_code == 200, res.text
        res = await sso_finish(
            client, idp, sub="sub-pending-1", email="pending1@example.com"
        )
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "ok"
    finally:
        await client.put(
            "/api/admin/settings", json={"requireApproval": False}, headers=admin
        )
