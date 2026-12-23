"""Desktop sync authentication, token isolation, and device revocation.

Access tokens issued for desktop sync use an HMAC key derived from
settings.JWT_SECRET with a domain-separation label, so web JWTs and
sync access tokens cannot be substituted for one another without
touching account-kit.

All SYNC_ENABLED checks read settings.SYNC_ENABLED dynamically on each
call so runtime/test overrides take effect immediately.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, HTTPException, Request
from fastapi.security import OAuth2PasswordBearer
from jose import JWTError, jwt as jose_jwt
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from account_kit.approval import assert_login_allowed
from account_kit.models import User
from account_kit.service import get_user_by_id
from app.config import settings
from app.db import get_db
from app.models import SyncDevice, SyncRefreshToken

SYNC_ACCESS_TYP = "sync_access"
SYNC_ACCESS_AUD = "perio-sync"
OAUTH_SESSION_TYP = "oauth_browser_session"
OAUTH_SESSION_COOKIE = "perio_oauth_sid"
OAUTH_COOKIE_PATH = "/api/v1/oauth"

_sync_bearer = OAuth2PasswordBearer(tokenUrl="/api/v1/oauth/token", auto_error=False)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _sync_jwt_secret() -> str:
    return hmac.new(
        settings.JWT_SECRET.encode("utf-8"),
        b"perio-sync-access-v1",
        hashlib.sha256,
    ).hexdigest()


def _oauth_session_secret() -> str:
    return hmac.new(
        settings.JWT_SECRET.encode("utf-8"),
        b"perio-oauth-session-v1",
        hashlib.sha256,
    ).hexdigest()


def _grace_fernet() -> Fernet:
    digest = hashlib.sha256(
        b"perio-sync-grace-v1:" + settings.JWT_SECRET.encode("utf-8")
    ).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_grace_response(payload_json: str) -> str:
    return _grace_fernet().encrypt(payload_json.encode("utf-8")).decode("ascii")


def decrypt_grace_response(token: str) -> Optional[str]:
    try:
        return _grace_fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, TypeError):
        return None


def require_sync_enabled() -> None:
    """Dynamically gate sync/OAuth endpoints on settings.SYNC_ENABLED."""
    if not settings.SYNC_ENABLED:
        raise HTTPException(
            status_code=503,
            detail={"code": "SYNC_DISABLED", "message": "桌面同步未启用"},
        )


def is_https_request(request: Request) -> bool:
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if proto:
        return proto == "https"
    return request.url.scheme.lower() == "https"


# ---- Browser OAuth confirmation session cookie --------------------------


def create_oauth_session_cookie(user_id: uuid.UUID) -> tuple[str, str]:
    """Return (signed_cookie_jwt, csrf_token)."""
    now = _now()
    ttl = int(settings.SYNC_OAUTH_SESSION_TTL_SECONDS)
    csrf = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    claims = {
        "typ": OAUTH_SESSION_TYP,
        "sub": str(user_id),
        "csrf": csrf,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=ttl)).timestamp()),
    }
    token = jose_jwt.encode(claims, _oauth_session_secret(), algorithm="HS256")
    return token, csrf


def parse_oauth_session_cookie(raw: Optional[str]) -> Optional[tuple[uuid.UUID, str]]:
    """Return (user_id, csrf_token) when the cookie is valid, else None."""
    if not raw:
        return None
    try:
        payload = jose_jwt.decode(raw, _oauth_session_secret(), algorithms=["HS256"])
        if payload.get("typ") != OAUTH_SESSION_TYP:
            return None
        user_id = uuid.UUID(str(payload.get("sub")))
        csrf = payload.get("csrf")
        if not isinstance(csrf, str) or len(csrf) < 16:
            return None
        return user_id, csrf
    except (JWTError, ValueError, TypeError):
        return None


def verify_oauth_csrf(submitted: Optional[str], expected: str) -> bool:
    if not submitted or not expected:
        return False
    return hmac.compare_digest(submitted, expected)


# ---- Sync access JWT (HS256, derived HMAC key) --------------------------


def issue_sync_access_token(
    *,
    owner_id: uuid.UUID,
    device_id: uuid.UUID,
    scope: str,
) -> tuple[str, int]:
    """Issue a short-lived sync_access JWT. Returns (token, expires_in)."""
    now = _now()
    ttl = int(settings.SYNC_ACCESS_TOKEN_TTL_SECONDS)
    claims: dict[str, Any] = {
        "typ": SYNC_ACCESS_TYP,
        "aud": SYNC_ACCESS_AUD,
        "sub": str(owner_id),
        "device_id": str(device_id),
        "scope": scope,
        "jti": str(uuid.uuid4()),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=ttl)).timestamp()),
    }
    token = jose_jwt.encode(claims, _sync_jwt_secret(), algorithm="HS256")
    return token, ttl


def decode_sync_access_token(raw: str) -> dict[str, Any]:
    return jose_jwt.decode(
        raw,
        _sync_jwt_secret(),
        algorithms=["HS256"],
        audience=SYNC_ACCESS_AUD,
    )


@dataclass(frozen=True)
class SyncContext:
    user: User
    owner_id: uuid.UUID
    device_id: uuid.UUID
    scopes: frozenset[str]
    jti: str


async def _validate_sync_token(db: AsyncSession, raw: Optional[str]) -> SyncContext:
    require_sync_enabled()
    invalid = HTTPException(
        status_code=401,
        detail={"code": "SYNC_TOKEN_INVALID", "message": "无效的同步访问令牌"},
        headers={"WWW-Authenticate": "Bearer"},
    )
    if not raw:
        raise invalid
    try:
        payload = decode_sync_access_token(raw)
        if payload.get("typ") != SYNC_ACCESS_TYP:
            raise invalid
        owner_id = uuid.UUID(str(payload.get("sub")))
        device_id = uuid.UUID(str(payload.get("device_id")))
        jti = str(payload.get("jti") or "")
        scope_str = str(payload.get("scope") or "")
    except (JWTError, ValueError, TypeError):
        raise invalid

    user = await get_user_by_id(db, owner_id)
    if user is None:
        raise invalid
    assert_login_allowed(user)
    if bool(user.is_admin):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "ADMIN_WORKBENCH_FORBIDDEN",
                "message": "管理员账号不能使用桌面同步",
            },
        )

    device = await db.scalar(
        select(SyncDevice).where(
            SyncDevice.id == device_id,
            SyncDevice.owner_id == owner_id,
        )
    )
    if device is None or device.revoked_at is not None:
        raise HTTPException(
            status_code=401,
            detail={"code": "DEVICE_REVOKED", "message": "设备已解绑或被吊销"},
            headers={"WWW-Authenticate": "Bearer"},
        )

    scopes = frozenset(s for s in scope_str.split() if s)
    return SyncContext(
        user=user,
        owner_id=owner_id,
        device_id=device_id,
        scopes=scopes,
        jti=jti,
    )


async def get_sync_context(
    token: Optional[str] = Depends(_sync_bearer),
    db: AsyncSession = Depends(get_db),
) -> SyncContext:
    return await _validate_sync_token(db, token)


def require_sync_scope(required_scope: str) -> Callable:
    async def _dep(ctx: SyncContext = Depends(get_sync_context)) -> SyncContext:
        if required_scope not in ctx.scopes:
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "INSUFFICIENT_SCOPE",
                    "message": f"缺少必要权限: {required_scope}",
                },
            )
        return ctx

    return _dep


require_sync_read = require_sync_scope("sync:read")
require_sync_write = require_sync_scope("sync:write")


# ---- Device & token revocation helpers ----------------------------------


async def revoke_sync_device(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    device_id: uuid.UUID,
    reason: str,
) -> bool:
    """Revoke one device owned by owner_id and all its refresh tokens.

    Does not commit; caller owns the transaction boundary.
    Returns True if the device exists for owner_id (whether newly revoked or not).
    """
    device = await db.scalar(
        select(SyncDevice)
        .where(SyncDevice.id == device_id, SyncDevice.owner_id == owner_id)
        .with_for_update()
    )
    if device is None:
        return False
    now = _now()
    if device.revoked_at is None:
        device.revoked_at = now
        device.revoked_reason = reason[:64]
    await db.execute(
        update(SyncRefreshToken)
        .where(
            SyncRefreshToken.owner_id == owner_id,
            SyncRefreshToken.device_id == device_id,
            SyncRefreshToken.revoked_at.is_(None),
        )
        .values(
            revoked_at=now,
            revoked_reason=reason[:64],
            grace_response_enc=None,
            grace_expires_at=None,
        )
    )
    # Also clear any remaining cached grace responses for this device.
    await db.execute(
        update(SyncRefreshToken)
        .where(
            SyncRefreshToken.owner_id == owner_id,
            SyncRefreshToken.device_id == device_id,
            SyncRefreshToken.grace_response_enc.is_not(None),
        )
        .values(grace_response_enc=None, grace_expires_at=None)
    )
    return True


async def revoke_all_user_sync_devices(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    reason: str,
) -> int:
    """Revoke all active desktop devices and refresh tokens for user_id.

    Does not commit; caller owns the transaction boundary (account-kit
    on_password_changed / on_deleted commit after the hook, while on_audit
    uses its own session and commits explicitly).
    """
    now = _now()
    res = await db.execute(
        update(SyncDevice)
        .where(SyncDevice.owner_id == user_id, SyncDevice.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason=reason[:64])
    )
    await db.execute(
        update(SyncRefreshToken)
        .where(
            SyncRefreshToken.owner_id == user_id,
            SyncRefreshToken.revoked_at.is_(None),
        )
        .values(
            revoked_at=now,
            revoked_reason=reason[:64],
            grace_response_enc=None,
            grace_expires_at=None,
        )
    )
    await db.execute(
        update(SyncRefreshToken)
        .where(
            SyncRefreshToken.owner_id == user_id,
            SyncRefreshToken.grace_response_enc.is_not(None),
        )
        .values(grace_response_enc=None, grace_expires_at=None)
    )
    return int(res.rowcount or 0)
