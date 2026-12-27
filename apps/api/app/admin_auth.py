"""Admin console session: HttpOnly cookie + desktop exchange codes.

Two ways into /admin/:
- Web: username/password login (account-kit, with its lockout and
  captcha) yields a Bearer JWT; POST /api/admin/session then mirrors
  it into an HttpOnly cookie so the console and the /app/ redirect
  work without exposing the token to page JS storage.
- Desktop (standalone): the manager window is already local, so a
  one-time in-memory code (loopback-only issue + exchange, 60s TTL,
  single use) is exchanged for the same HttpOnly cookie. No admin
  password is stored anywhere; when the cookie expires the console
  silently re-exchanges while it is still served to loopback.

The cookie carries the admin's account-kit JWT. This middleware
translates it into an Authorization header for admin API paths only
(so existing require_admin endpoints work unchanged), demands a
custom header on cookie-authenticated mutations (CSRF guard on top
of SameSite=Lax), and enforces admin-initiated session revocation:
stateless JWTs cannot be un-issued, so revocation records an
``exp`` threshold per user and any token expiring at or before it
is refused with 401 SESSION_REVOKED.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import time
import uuid
from datetime import datetime, timezone

from jose import JWTError, jwt
from sqlalchemy import select

from app.config import settings

ADMIN_COOKIE = "perio_admin_session"
ADMIN_COOKIE_PATH = "/"
# Paths where the admin cookie may authenticate. Everything else
# (workbench business APIs, sync, OAuth) ignores the cookie, so a
# cookie alone can never reach patient data.
_COOKIE_PATH_PREFIXES = (
    "/api/admin/",
    "/api/v1/admin/",
    "/api/v1/auth/me",
    "/api/v1/auth/change-password",
    "/api/v1/auth/logout",
)
_MUTATING = {"POST", "PUT", "PATCH", "DELETE"}

# --- one-time desktop exchange codes (in-memory only) ---------------------

_CODE_TTL_SECONDS = 60
_codes: dict[str, float] = {}
_codes_lock = threading.Lock()


def issue_exchange_code() -> str:
    code = secrets.token_urlsafe(32)
    digest = hashlib.sha256(code.encode()).hexdigest()
    now = time.monotonic()
    with _codes_lock:
        for key in [k for k, exp in _codes.items() if exp <= now]:
            del _codes[key]
        _codes[digest] = now + _CODE_TTL_SECONDS
    return code


def consume_exchange_code(code: str) -> bool:
    if not code:
        return False
    digest = hashlib.sha256(code.strip().encode()).hexdigest()
    now = time.monotonic()
    with _codes_lock:
        expires = _codes.pop(digest, None)
    return expires is not None and expires > now


# --- session revocation thresholds ----------------------------------------

REVOKED_KEY_PREFIX = "revoked_exp_before:"
_revoked_cache: dict[str, tuple[int, float]] = {}
_REVOKED_CACHE_TTL = 5.0


def note_revoked(user_id: uuid.UUID, threshold_exp: int) -> None:
    _revoked_cache[str(user_id)] = (threshold_exp, time.monotonic())


async def _revoked_threshold(user_id: str) -> int:
    cached = _revoked_cache.get(user_id)
    now = time.monotonic()
    if cached and now - cached[1] < _REVOKED_CACHE_TTL:
        return cached[0]
    threshold = 0
    try:
        from app.db import async_session_maker
        from app.models import AppSetting

        async with async_session_maker() as db:
            row = await db.scalar(
                select(AppSetting).where(
                    AppSetting.key == f"{REVOKED_KEY_PREFIX}{user_id}"
                )
            )
            if row is not None and row.value is not None:
                threshold = int(row.value)
    except Exception:
        # A revocation lookup failure must not take the API down;
        # the cached value (if any) still applies.
        return cached[0] if cached else 0
    _revoked_cache[user_id] = (threshold, now)
    return threshold


def _decode_bearer(raw: str) -> dict | None:
    try:
        return jwt.decode(
            raw, settings.JWT_SECRET, algorithms=["HS256"],
            options={"verify_exp": False},
        )
    except (JWTError, ValueError, TypeError):
        return None


async def _is_revoked(raw_token: str) -> bool:
    payload = _decode_bearer(raw_token)
    if not payload:
        return False
    sub = str(payload.get("sub") or "")
    exp = payload.get("exp")
    if not sub or not isinstance(exp, (int, float)):
        return False
    threshold = await _revoked_threshold(sub)
    return threshold > 0 and int(exp) <= threshold


def admin_cookie_value_for(user) -> str:
    """Mint the admin JWT carried by the HttpOnly cookie."""
    from account_kit.config import get_config
    from account_kit.security import create_access_token

    return create_access_token(
        get_config(),
        user_id=str(user.id),
        username=user.username,
        role=user.role,
        is_admin=bool(user.is_admin),
    )


def set_admin_cookie(response, request, token: str) -> None:
    from app.sync_auth import is_https_request

    response.set_cookie(
        key=ADMIN_COOKIE,
        value=token,
        max_age=24 * 3600,
        path=ADMIN_COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
    )


def clear_admin_cookie(response, request) -> None:
    from app.sync_auth import is_https_request

    response.delete_cookie(
        key=ADMIN_COOKIE,
        path=ADMIN_COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
    )


class AdminSessionMiddleware:
    """Pure ASGI: cookie->Bearer for admin paths, CSRF, revocation."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path") or ""
        headers = {
            k.decode("latin-1").lower(): v.decode("latin-1")
            for k, v in scope.get("headers") or []
        }
        auth = headers.get("authorization") or ""
        bearer = auth[7:].strip() if auth.lower().startswith("bearer ") else ""

        cookie_used = False
        if not bearer and path.startswith(_COOKIE_PATH_PREFIXES):
            cookie = _cookie_value(headers.get("cookie") or "", ADMIN_COOKIE)
            if cookie:
                if scope.get("method") in _MUTATING and headers.get(
                    "x-perio-admin"
                ) != "1":
                    await _json_error(
                        send, 403, "CSRF_CHECK_FAILED",
                        "管理会话请求缺少校验头，请刷新管理界面后重试",
                    )
                    return
                bearer = cookie
                cookie_used = True
                scope = dict(scope)
                scope["headers"] = list(scope.get("headers") or []) + [
                    (b"authorization", f"Bearer {cookie}".encode("latin-1"))
                ]

        if bearer and path.startswith("/api/") and await _is_revoked(bearer):
            await _json_error(
                send, 401, "SESSION_REVOKED", "会话已被管理员撤销，请重新登录"
            )
            return
        await self.app(scope, receive, send)


def _cookie_value(header: str, name: str) -> str:
    for part in header.split(";"):
        key, _, value = part.strip().partition("=")
        if key == name:
            return value.strip()
    return ""


async def _json_error(send, status: int, code: str, message: str) -> None:
    body = json.dumps(
        {"detail": {"code": code, "message": message}}, ensure_ascii=False
    ).encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"cache-control", b"no-store"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


def revocation_threshold() -> int:
    """exp ceiling for tokens issued up to now.

    Kit JWTs carry exp but no iat; with a fixed access TTL, exp is a
    faithful issue-time proxy: tokens issued before the revocation
    expire at or before now+TTL, tokens from a fresh login after it.
    """
    try:
        from account_kit.config import get_config

        ttl_seconds = int(get_config().access_token_expire_minutes) * 60
    except Exception:
        ttl_seconds = 24 * 3600
    return int(datetime.now(timezone.utc).timestamp()) + ttl_seconds


def codes_equal(a: str, b: str) -> bool:  # pragma: no cover - tiny helper
    return hmac.compare_digest(a or "", b or "")
