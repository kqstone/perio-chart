"""OAuth 2.1 + PKCE authorization code, token rotation, and revocation service.

Implements contract sections 5.1 and 5.3:
- Strict loopback redirect_uri validation (127.0.0.1:<port>/callback only).
- Mandatory PKCE S256 (plain rejected).
- One-shot hashed authorization codes; consumed atomically BEFORE verifier
  check so brute-forcing a code_verifier invalidates the code.
- Anti-squatting device registration (refuses cross-owner or revoked device_id).
- Rotating refresh tokens with reuse detection (whole family + device revoke)
  and a Fernet-encrypted weak-network grace cache (default 20s) keyed by
  client-supplied refresh_request_id.
- RFC 7009 token revocation (unknown/already-revoked tokens return ok).

Security rule: never log raw code, state, code_verifier, access_token,
refresh_token, Authorization header, or CSRF token.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from account_kit.approval import assert_login_allowed
from account_kit.i18n import AccountError
from account_kit.models import User
from account_kit.service import get_user_by_id
from app.config import settings
from app.models import OAuthAuthCode, SyncDevice, SyncRefreshToken
from app.sync_auth import (
    decrypt_grace_response,
    encrypt_grace_response,
    issue_sync_access_token,
)

DEFAULT_SCOPE = "sync:read sync:write"
ALLOWED_SCOPES = frozenset({"sync:read", "sync:write"})

_REDIRECT_URI_RE = re.compile(
    r"^http://127\.0\.0\.1:"
    r"([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])"
    r"/callback$"
)
_CODE_CHALLENGE_RE = re.compile(r"^[A-Za-z0-9_-]{43,128}$")
_CODE_VERIFIER_RE = re.compile(r"^[A-Za-z0-9._~-]{43,128}$")


class OAuthError(Exception):
    def __init__(self, error: str, description: str, status_code: int = 400) -> None:
        super().__init__(description)
        self.error = error
        self.description = description
        self.status_code = status_code

    def to_payload(self) -> dict[str, str]:
        return {"error": self.error, "error_description": self.description}


@dataclass(frozen=True)
class AuthorizeParams:
    client_id: str
    redirect_uri: str
    code_challenge: str
    code_challenge_method: str
    state: str
    scope: str


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def hash_auth_code(raw_code: str) -> str:
    return hashlib.sha256(("oauth-code:" + raw_code).encode("utf-8")).hexdigest()


def hash_refresh_token(raw_token: str) -> str:
    return hashlib.sha256(("sync-rt:" + raw_token).encode("utf-8")).hexdigest()


def compute_s256_challenge(code_verifier: str) -> str:
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def verify_pkce_s256(code_verifier: str, code_challenge: str) -> bool:
    if not _CODE_VERIFIER_RE.fullmatch(code_verifier or ""):
        return False
    computed = compute_s256_challenge(code_verifier)
    return hmac.compare_digest(computed, code_challenge)


def validate_redirect_uri(redirect_uri: str) -> bool:
    return bool(redirect_uri and _REDIRECT_URI_RE.fullmatch(redirect_uri))


def normalize_scope(scope: Optional[str]) -> str:
    raw = (scope or "").strip()
    if not raw:
        return DEFAULT_SCOPE
    parts = raw.split()
    seen: list[str] = []
    for part in parts:
        if part not in ALLOWED_SCOPES:
            raise OAuthError("invalid_scope", f"不支持的权限范围: {part}")
        if part not in seen:
            seen.append(part)
    if not seen:
        raise OAuthError("invalid_scope", "权限范围不能为空")
    return " ".join(seen)


def validate_authorize_params(
    *,
    response_type: Optional[str],
    client_id: Optional[str],
    redirect_uri: Optional[str],
    code_challenge: Optional[str],
    code_challenge_method: Optional[str],
    state: Optional[str],
    scope: Optional[str],
) -> AuthorizeParams:
    """Strictly validate authorize/confirm parameters. Never redirects on error."""
    if response_type != "code":
        raise OAuthError("unsupported_response_type", "仅支持 response_type=code")
    expected_client_id = settings.SYNC_OAUTH_CLIENT_ID.strip()
    if not client_id or client_id != expected_client_id:
        raise OAuthError("invalid_client", "未知的 client_id")
    if not redirect_uri or not validate_redirect_uri(redirect_uri):
        raise OAuthError(
            "invalid_request",
            "redirect_uri 非法，仅允许 http://127.0.0.1:<port>/callback",
        )
    if code_challenge_method != "S256":
        raise OAuthError("invalid_request", "仅支持 PKCE code_challenge_method=S256")
    if not code_challenge or not _CODE_CHALLENGE_RE.fullmatch(code_challenge):
        raise OAuthError("invalid_request", "code_challenge 格式非法")
    if not state or not (16 <= len(state) <= 256):
        raise OAuthError("invalid_request", "state 长度须在 16 到 256 之间")
    norm_scope = normalize_scope(scope)
    return AuthorizeParams(
        client_id=client_id,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
        state=state,
        scope=norm_scope,
    )


async def issue_auth_code(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    params: AuthorizeParams,
) -> str:
    """Persist a hashed one-shot authorization code and return the raw code."""
    now = _now()
    # Opportunistic cleanup of expired codes.
    await db.execute(delete(OAuthAuthCode).where(OAuthAuthCode.expires_at <= now))
    raw_code = secrets.token_urlsafe(32)
    ttl = int(settings.SYNC_AUTH_CODE_TTL_SECONDS)
    db.add(
        OAuthAuthCode(
            code_hash=hash_auth_code(raw_code),
            user_id=user_id,
            client_id=params.client_id,
            redirect_uri=params.redirect_uri,
            scope=params.scope,
            code_challenge=params.code_challenge,
            code_challenge_method=params.code_challenge_method,
            expires_at=now + timedelta(seconds=ttl),
        )
    )
    await db.commit()
    return raw_code


async def _consume_auth_code(
    db: AsyncSession,
    *,
    raw_code: str,
    client_id: str,
    redirect_uri: str,
) -> OAuthAuthCode:
    """Atomically mark the authorization code used and commit immediately.

    Mirrors sso_service._consume_state so a failed PKCE verifier check or
    concurrent replay still burns the code and blocks brute-force retries.
    """
    row = await db.scalar(
        select(OAuthAuthCode)
        .where(OAuthAuthCode.code_hash == hash_auth_code(raw_code))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    now = _now()
    if (
        row is None
        or row.used_at is not None
        or _aware(row.expires_at) <= now
        or row.client_id != client_id
        or row.redirect_uri != redirect_uri
    ):
        await db.rollback()
        raise OAuthError("invalid_grant", "授权码无效或已过期")
    row.used_at = now
    await db.commit()
    return row


def _build_token_response(
    *,
    access_token: str,
    expires_in: int,
    refresh_token: str,
    refresh_expires_in: int,
    scope: str,
    device_id: uuid.UUID,
    user: User,
) -> dict[str, Any]:
    return {
        "token_type": "Bearer",
        "access_token": access_token,
        "expires_in": expires_in,
        "refresh_token": refresh_token,
        "refresh_expires_in": refresh_expires_in,
        "scope": scope,
        "device_id": str(device_id),
        "user": {
            "id": str(user.id),
            "username": user.username,
            "email": user.email,
        },
    }


def _check_user_allowed(user: Optional[User]) -> User:
    if user is None:
        raise OAuthError("invalid_grant", "用户不存在或不可用")
    try:
        assert_login_allowed(user)
    except AccountError as exc:
        raise OAuthError("invalid_grant", "账号当前不可登录") from exc
    if bool(user.is_admin):
        raise OAuthError(
            "access_denied", "管理员账号不能使用桌面同步", status_code=403
        )
    return user


async def exchange_authorization_code(
    db: AsyncSession,
    *,
    code: str,
    redirect_uri: str,
    client_id: str,
    code_verifier: str,
    device_id_raw: str,
    device_name: str,
    platform: str,
    app_version: str,
    client_ip: Optional[str],
) -> dict[str, Any]:
    expected_client_id = settings.SYNC_OAUTH_CLIENT_ID.strip()
    if not client_id or client_id != expected_client_id:
        raise OAuthError("invalid_client", "未知的 client_id")
    if not code or not redirect_uri or not code_verifier:
        raise OAuthError("invalid_request", "缺少必要参数")
    if not validate_redirect_uri(redirect_uri):
        raise OAuthError("invalid_request", "redirect_uri 非法")
    try:
        device_id = uuid.UUID(str(device_id_raw).strip())
    except (ValueError, TypeError, AttributeError):
        raise OAuthError("invalid_request", "device_id 必须是合法 UUID")

    # Consume BEFORE verifying code_verifier to prevent brute-force guessing.
    code_row = await _consume_auth_code(
        db,
        raw_code=code,
        client_id=client_id,
        redirect_uri=redirect_uri,
    )
    if code_row.code_challenge_method != "S256" or not verify_pkce_s256(
        code_verifier, code_row.code_challenge
    ):
        raise OAuthError("invalid_grant", "PKCE 校验失败")

    user = _check_user_allowed(await get_user_by_id(db, code_row.user_id))
    now = _now()

    # Anti-squatting device registration (contract 4.1(2)).
    device = await db.scalar(
        select(SyncDevice)
        .where(SyncDevice.id == device_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if device is not None:
        if device.owner_id != user.id:
            await db.rollback()
            raise OAuthError("invalid_request", "DEVICE_ID_CONFLICT")
        if device.revoked_at is not None:
            await db.rollback()
            raise OAuthError("invalid_grant", "设备已吊销，请使用新 device_id 重新绑定")
        device.client_id = client_id
        device.device_name = (device_name or "")[:128]
        device.platform = (platform or "")[:32]
        device.app_version = (app_version or "")[:32]
        device.last_seen_at = now
        device.last_ip = (client_ip or "")[:64] or None
    else:
        device = SyncDevice(
            id=device_id,
            owner_id=user.id,
            client_id=client_id,
            device_name=(device_name or "")[:128],
            platform=(platform or "")[:32],
            app_version=(app_version or "")[:32],
            created_at=now,
            last_seen_at=now,
            last_ip=(client_ip or "")[:64] or None,
        )
        db.add(device)
        await db.flush()

    access_token, expires_in = issue_sync_access_token(
        owner_id=user.id,
        device_id=device_id,
        scope=code_row.scope,
    )
    raw_refresh = secrets.token_urlsafe(48)
    sliding_delta = timedelta(days=int(settings.SYNC_REFRESH_TOKEN_SLIDING_DAYS))
    max_delta = timedelta(days=int(settings.SYNC_REFRESH_TOKEN_MAX_DAYS))
    family_expires_at = now + max_delta
    refresh_expires_at = min(now + sliding_delta, family_expires_at)

    db.add(
        SyncRefreshToken(
            token_hash=hash_refresh_token(raw_refresh),
            family_id=uuid.uuid4(),
            owner_id=user.id,
            device_id=device_id,
            scope=code_row.scope,
            expires_at=refresh_expires_at,
            family_expires_at=family_expires_at,
            created_at=now,
        )
    )
    await db.commit()

    return _build_token_response(
        access_token=access_token,
        expires_in=expires_in,
        refresh_token=raw_refresh,
        refresh_expires_in=max(0, int((refresh_expires_at - now).total_seconds())),
        scope=code_row.scope,
        device_id=device_id,
        user=user,
    )


async def rotate_refresh_token(
    db: AsyncSession,
    *,
    refresh_token: str,
    client_id: str,
    device_id_raw: Optional[str],
    refresh_request_id: Optional[str],
    client_ip: Optional[str],
) -> dict[str, Any]:
    expected_client_id = settings.SYNC_OAUTH_CLIENT_ID.strip()
    if not client_id or client_id != expected_client_id:
        raise OAuthError("invalid_client", "未知的 client_id")
    if not refresh_token:
        raise OAuthError("invalid_request", "缺少 refresh_token")

    req_id = (refresh_request_id or "").strip() or None
    if req_id is not None and len(req_id) > 64:
        raise OAuthError("invalid_request", "refresh_request_id 过长")

    row = await db.scalar(
        select(SyncRefreshToken)
        .where(SyncRefreshToken.token_hash == hash_refresh_token(refresh_token))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise OAuthError("invalid_grant", "refresh token invalid")

    device = await db.scalar(
        select(SyncDevice)
        .where(SyncDevice.id == row.device_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if device is None or device.client_id != client_id:
        await db.rollback()
        raise OAuthError("invalid_grant", "refresh token invalid")

    if device_id_raw:
        try:
            provided_device_id = uuid.UUID(str(device_id_raw).strip())
        except (ValueError, TypeError, AttributeError):
            await db.rollback()
            raise OAuthError("invalid_grant", "refresh token invalid")
        if provided_device_id != row.device_id:
            await db.rollback()
            raise OAuthError("invalid_grant", "refresh token invalid")

    if device.revoked_at is not None:
        await db.rollback()
        raise OAuthError("invalid_grant", "device revoked")

    user = _check_user_allowed(await get_user_by_id(db, row.owner_id))
    now = _now()

    if row.revoked_at is not None:
        # Check encrypted weak-network grace window first.
        grace_ok = (
            row.revoked_reason == "rotated"
            and row.grace_expires_at is not None
            and _aware(row.grace_expires_at) > now
            and req_id is not None
            and row.rotated_request_id is not None
            and hmac.compare_digest(row.rotated_request_id, req_id)
            and row.grace_response_enc is not None
        )
        if grace_ok:
            decrypted = decrypt_grace_response(row.grace_response_enc or "")
            if decrypted is not None:
                try:
                    cached = json.loads(decrypted)
                    await db.rollback()
                    return cached
                except ValueError:
                    pass

        # Reuse attack detected: revoke the entire token family and device.
        await db.execute(
            update(SyncRefreshToken)
            .where(
                SyncRefreshToken.family_id == row.family_id,
                SyncRefreshToken.revoked_at.is_(None),
            )
            .values(
                revoked_at=now,
                revoked_reason="reuse_detected",
                grace_response_enc=None,
                grace_expires_at=None,
            )
        )
        await db.execute(
            update(SyncRefreshToken)
            .where(
                SyncRefreshToken.family_id == row.family_id,
                SyncRefreshToken.grace_response_enc.is_not(None),
            )
            .values(grace_response_enc=None, grace_expires_at=None)
        )
        device.revoked_at = now
        device.revoked_reason = "reuse_detected"
        await db.commit()
        raise OAuthError("invalid_grant", "refresh token reused")

    if _aware(row.expires_at) <= now or _aware(row.family_expires_at) <= now:
        await db.rollback()
        raise OAuthError("invalid_grant", "refresh token expired")

    # Normal rotation.
    access_token, expires_in = issue_sync_access_token(
        owner_id=user.id,
        device_id=device.id,
        scope=row.scope,
    )
    new_raw_refresh = secrets.token_urlsafe(48)
    sliding_delta = timedelta(days=int(settings.SYNC_REFRESH_TOKEN_SLIDING_DAYS))
    family_expires_at = _aware(row.family_expires_at)
    new_expires_at = min(now + sliding_delta, family_expires_at)
    new_row_id = uuid.uuid4()

    db.add(
        SyncRefreshToken(
            id=new_row_id,
            token_hash=hash_refresh_token(new_raw_refresh),
            family_id=row.family_id,
            owner_id=user.id,
            device_id=device.id,
            scope=row.scope,
            expires_at=new_expires_at,
            family_expires_at=family_expires_at,
            created_at=now,
        )
    )
    await db.flush()

    response_payload = _build_token_response(
        access_token=access_token,
        expires_in=expires_in,
        refresh_token=new_raw_refresh,
        refresh_expires_in=max(0, int((new_expires_at - now).total_seconds())),
        scope=row.scope,
        device_id=device.id,
        user=user,
    )

    row.revoked_at = now
    row.revoked_reason = "rotated"
    row.replaced_by_id = new_row_id
    row.rotated_request_id = req_id
    if req_id is not None:
        grace_seconds = int(settings.SYNC_REFRESH_GRACE_SECONDS)
        row.grace_expires_at = now + timedelta(seconds=grace_seconds)
        row.grace_response_enc = encrypt_grace_response(json.dumps(response_payload))
    else:
        row.grace_expires_at = None
        row.grace_response_enc = None

    device.last_seen_at = now
    device.last_ip = (client_ip or "")[:64] or None
    await db.commit()
    return response_payload


async def revoke_by_refresh_token(
    db: AsyncSession,
    *,
    raw_token: str,
    owner_id: Optional[uuid.UUID] = None,
) -> None:
    """RFC 7009 revocation for a refresh token; silent no-op if unknown."""
    if not raw_token:
        return
    row = await db.scalar(
        select(SyncRefreshToken)
        .where(SyncRefreshToken.token_hash == hash_refresh_token(raw_token))
        .with_for_update()
    )
    if row is None:
        return
    if owner_id is not None and row.owner_id != owner_id:
        return
    now = _now()
    await db.execute(
        update(SyncRefreshToken)
        .where(
            SyncRefreshToken.family_id == row.family_id,
            SyncRefreshToken.revoked_at.is_(None),
        )
        .values(
            revoked_at=now,
            revoked_reason="revoke",
            grace_response_enc=None,
            grace_expires_at=None,
        )
    )
    await db.execute(
        update(SyncRefreshToken)
        .where(
            SyncRefreshToken.family_id == row.family_id,
            SyncRefreshToken.grace_response_enc.is_not(None),
        )
        .values(grace_response_enc=None, grace_expires_at=None)
    )
    await db.execute(
        update(SyncDevice)
        .where(SyncDevice.id == row.device_id, SyncDevice.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason="revoke")
    )
    await db.commit()
