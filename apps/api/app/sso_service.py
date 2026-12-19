"""SSO relying party (course IdP): PKCE start, bind-ticket finish.

Trimmed port of dental's sso_service for perio's smaller surface:
no 2FA, no orphan/reclaim handling, and — unlike dental — never a
silent merge by email. An unbound IdP identity always goes through the
bind ticket two-choice flow (bind an existing local account with its
password, or create a new account). Admin accounts can never bind or
sign in via SSO. Token issuing reuses account-kit's
complete_login_tokens, so SSO sessions are identical to password ones.

State/PKCE rows persist in sso_states (hashed, one-shot); bind tickets
reuse account-kit's auth.bind_tickets.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlencode
from uuid import uuid4

import httpx
from jose import jwt as jose_jwt
from jose.exceptions import JWTError
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from account_kit import audit as audit_mod
from account_kit.approval import assert_login_allowed, notify_admins_pending, provision_user
from account_kit.audit import audit, request_ip
from account_kit.bind_target import verify_bind_target
from account_kit.bind_ticket import consume_bind_ticket, issue_bind_ticket, load_bind_ticket
from account_kit.config import get_config
from account_kit.i18n import account_error
from account_kit.models import User
from account_kit.otp import normalize_email
from account_kit.service import complete_login_tokens, email_allowed
from account_kit.sso.rp import (
    discover,
    exchange_authorization_code,
    fetch_userinfo,
    verify_id_token,
)
from app.config import settings
from app.models import SsoIdentity, SsoState
from app.settings_store import get_registration_settings

logger = logging.getLogger(__name__)

PROVIDER_NAME = "Gingiva"
_SCOPE = "openid email profile"
_STATE_TTL_SECONDS = 600
_ADMIN_LIKE = re.compile(r"admin|administrator|sysadmin|system[_\-]?admin|管理员|管理", re.IGNORECASE)
_USERNAME_KEEP = re.compile(r"[^A-Za-z0-9._-]")
_LEADING_SEP = re.compile(r"^[._-]+")
_USERNAME_OK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def sso_issuer() -> str:
    return (settings.SSO_ISSUER or "").strip().rstrip("/")


def sso_configured() -> bool:
    return bool(
        sso_issuer()
        and (settings.SSO_CLIENT_ID or "").strip()
        and (settings.SSO_CLIENT_SECRET or "").strip()
        and (settings.SSO_REDIRECT_URI or "").strip()
    )


def sso_enabled() -> bool:
    return bool(settings.SSO_ENABLED) and sso_configured()


def require_sso_ready() -> None:
    if not settings.SSO_ENABLED:
        raise account_error(403, "SSO_DISABLED")
    if not sso_configured():
        raise account_error(503, "SSO_NOT_CONFIGURED")


def status_payload() -> dict[str, Any]:
    return {"enabled": sso_enabled(), "provider_name": PROVIDER_NAME}


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _state_hash(state: str) -> str:
    return hashlib.sha256(("sso-state:" + state).encode("utf-8")).hexdigest()


async def start_authorization(
    db: AsyncSession, *, mode: str = "login", bind_user: Optional[User] = None
) -> str:
    """Persist a one-shot state/PKCE row; return the authorize URL.

    The browser authorize page is always issuer + /sso/authorize. The
    discovery document's authorization_endpoint is a POST API on the
    course IdP; sending the browser there returns 405 (dental hit this).
    Discovery is still used for token/userinfo/JWKS endpoints.
    """
    require_sso_ready()
    if mode not in ("login", "bind"):
        mode = "login"
    if mode == "bind":
        if bind_user is None:
            raise account_error(401, "AUTH_INVALID", headers={"WWW-Authenticate": "Bearer"})
        _forbid_admin(bind_user)
    verifier = secrets.token_urlsafe(64)
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    state = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(32)
    redirect_uri = settings.SSO_REDIRECT_URI.strip()
    now = _now()
    # Opportunistic cleanup so abandoned attempts do not accumulate.
    await db.execute(delete(SsoState).where(SsoState.expires_at <= now))
    db.add(
        SsoState(
            state_hash=_state_hash(state),
            code_verifier=verifier,
            nonce=nonce,
            redirect_uri=redirect_uri,
            mode=mode,
            bind_user_id=bind_user.id if bind_user is not None else None,
            expires_at=now + timedelta(seconds=_STATE_TTL_SECONDS),
        )
    )
    await db.commit()
    query = urlencode(
        {
            "response_type": "code",
            "client_id": settings.SSO_CLIENT_ID.strip(),
            "redirect_uri": redirect_uri,
            "scope": _SCOPE,
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
    )
    return f"{sso_issuer()}/sso/authorize?{query}"


async def _consume_state(db: AsyncSession, state: str) -> SsoState:
    """Mark the state used and commit immediately, before any IdP call,
    so a replayed callback fails even if the first attempt errors."""
    raw = (state or "").strip()
    if not raw:
        raise account_error(400, "SSO_STATE_REQUIRED")
    row = await db.scalar(
        select(SsoState)
        .where(SsoState.state_hash == _state_hash(raw))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    now = _now()
    if row is None or row.used_at is not None or _aware(row.expires_at) <= now:
        await db.rollback()
        raise account_error(400, "SSO_STATE_INVALID")
    row.used_at = now
    await db.commit()
    return row


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


async def _fetch_jwks(doc: dict[str, Any]) -> Optional[dict[str, Any]]:
    uri = str(doc.get("jwks_uri") or "").strip()
    if not uri:
        return None
    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.get(uri)
        response.raise_for_status()
        data = response.json()
    return data if isinstance(data, dict) else None


def _claim(claims: dict[str, Any], info: dict[str, Any], *keys: str) -> str:
    for key in keys:
        for source in (claims, info):
            raw = source.get(key)
            if isinstance(raw, str) and raw.strip():
                return raw.strip()
            if raw is not None and not isinstance(raw, (dict, list)) and str(raw).strip():
                return str(raw).strip()
    return ""


def _claim_email_verified(claims: dict[str, Any], info: dict[str, Any]) -> bool:
    for source in (claims, info):
        value = source.get("email_verified")
        if value is True:
            return True
        if isinstance(value, str) and value.strip().lower() in ("true", "1", "yes"):
            return True
    return False


async def _exchange_oidc(
    *, code: str, pending: SsoState
) -> tuple[str, str, str, str, bool]:
    """Code -> verified (issuer, subject, email, name, email_verified)."""
    code = (code or "").strip()
    if not code:
        raise account_error(400, "SSO_CODE_INVALID")
    issuer = sso_issuer()
    try:
        doc = await discover(issuer)
    except Exception as exc:
        logger.warning("SSO discovery failed: %s", exc)
        raise account_error(502, "SSO_IDP_UNREACHABLE") from exc
    try:
        token = await exchange_authorization_code(
            client_id=settings.SSO_CLIENT_ID.strip(),
            client_secret=settings.SSO_CLIENT_SECRET.strip(),
            code=code,
            redirect_uri=pending.redirect_uri,
            code_verifier=pending.code_verifier,
            token_endpoint=str(doc.get("token_endpoint") or ""),
            issuer=issuer,
        )
    except httpx.HTTPStatusError as exc:
        logger.info("SSO token exchange rejected: %s", exc)
        raise account_error(400, "SSO_CODE_INVALID") from exc
    except Exception as exc:
        logger.warning("SSO token exchange failed: %s", exc)
        raise account_error(502, "SSO_IDP_UNREACHABLE") from exc
    if not isinstance(token, dict):
        raise account_error(400, "SSO_CODE_INVALID")
    id_token = token.get("id_token")
    if not isinstance(id_token, str) or not id_token:
        raise account_error(400, "SSO_CODE_INVALID")
    # RS256 + JWKS only: never accept an HS256 id_token signed with the
    # client secret, even though account-kit's verifier supports it.
    try:
        alg = str(jose_jwt.get_unverified_header(id_token).get("alg") or "").upper()
    except JWTError as exc:
        raise account_error(400, "SSO_CODE_INVALID") from exc
    if alg != "RS256":
        raise account_error(400, "SSO_CODE_INVALID")
    try:
        jwks = await _fetch_jwks(doc)
    except Exception as exc:
        logger.warning("SSO JWKS fetch failed: %s", exc)
        raise account_error(502, "SSO_IDP_UNREACHABLE") from exc
    try:
        claims = verify_id_token(
            id_token,
            issuer=issuer,
            audience=settings.SSO_CLIENT_ID.strip(),
            nonce=pending.nonce,
            jwks=jwks,
        )
    except JWTError as exc:
        raise account_error(400, "SSO_CODE_INVALID") from exc
    info: dict[str, Any] = {}
    access = token.get("access_token")
    if isinstance(access, str) and access:
        try:
            fetched = await fetch_userinfo(
                access_token=access,
                userinfo_endpoint=str(doc.get("userinfo_endpoint") or ""),
                issuer=issuer,
            )
            if isinstance(fetched, dict):
                info = fetched
        except Exception:
            # id_token claims alone are enough; userinfo only enriches.
            logger.info("SSO userinfo fetch failed", exc_info=True)
    subject = _claim(claims, info, "sub")
    info_sub = str(info.get("sub") or "").strip()
    if info_sub and subject and info_sub != subject:
        raise account_error(400, "SSO_CODE_INVALID")
    if not subject:
        raise account_error(400, "SSO_INVALID_REQUEST")
    email = normalize_email(_claim(claims, info, "email"))
    if not email:
        raise account_error(403, "SSO_EMAIL_REQUIRED")
    name = _claim(claims, info, "name", "preferred_username", "username")[:100]
    return issuer, subject, email, name, _claim_email_verified(claims, info)


async def _identity_by_subject(
    db: AsyncSession, issuer: str, subject: str
) -> Optional[SsoIdentity]:
    return await db.scalar(
        select(SsoIdentity).where(
            SsoIdentity.issuer == issuer, SsoIdentity.subject == subject
        )
    )


async def _identity_by_user(
    db: AsyncSession, user_id, issuer: str
) -> Optional[SsoIdentity]:
    return await db.scalar(
        select(SsoIdentity).where(
            SsoIdentity.user_id == user_id, SsoIdentity.issuer == issuer
        )
    )


async def _user_by_email(db: AsyncSession, email: str) -> Optional[User]:
    rows = list(
        (
            await db.execute(
                select(User).where(func.lower(User.email) == normalize_email(email))
            )
        )
        .scalars()
        .all()
    )
    if len(rows) > 1:
        raise account_error(403, "SSO_EMAIL_AMBIGUOUS")
    return rows[0] if rows else None


def _forbid_admin(user: User) -> None:
    if bool(user.is_admin):
        raise account_error(403, "SSO_ADMIN_FORBIDDEN")


def _user_public(user: User) -> dict[str, Any]:
    return {
        "id": str(user.id),
        "username": user.username,
        "email": user.email,
        "approval_status": (user.approval_status or "approved"),
    }


async def _tokens_for(
    db: AsyncSession, user: User, *, request=None, via: str
) -> dict[str, Any]:
    config = get_config()
    _user, body = await complete_login_tokens(
        db, config, user, force=True, device_name="SSO"
    )
    await audit(
        db,
        config,
        audit_mod.LOGIN_SSO,
        user_id=user.id,
        request=request,
        device_name="SSO",
        meta={"via": via},
    )
    return {"status": "ok", **body}


async def _bind_identity(
    db: AsyncSession, user: User, issuer: str, subject: str, email: str
) -> SsoIdentity:
    """Insert the binding, rejecting either side already bound elsewhere.
    Flushes but does not commit; the caller owns the transaction."""
    by_subject = await _identity_by_subject(db, issuer, subject)
    if by_subject is not None:
        if str(by_subject.user_id) == str(user.id):
            return by_subject
        raise account_error(409, "SSO_IDENTITY_ALREADY_BOUND")
    by_user = await _identity_by_user(db, user.id, issuer)
    if by_user is not None:
        raise account_error(409, "SSO_TARGET_ALREADY_BOUND")
    identity = SsoIdentity(
        id=uuid4(),
        user_id=user.id,
        issuer=issuer,
        subject=subject,
        email_at_bind=email or "",
        last_login_at=_now(),
    )
    db.add(identity)
    try:
        async with db.begin_nested():
            await db.flush()
    except IntegrityError as exc:
        raise account_error(409, "SSO_IDENTITY_ALREADY_BOUND") from exc
    return identity


async def finish_authorization(
    db: AsyncSession,
    *,
    code: str,
    state: str,
    current_user: Optional[User] = None,
    request=None,
) -> dict[str, Any]:
    require_sso_ready()
    pending = await _consume_state(db, state)
    issuer, subject, email, name, email_verified = await _exchange_oidc(
        code=code, pending=pending
    )

    if pending.mode == "bind":
        if current_user is None or str(pending.bind_user_id) != str(current_user.id):
            raise account_error(400, "SSO_INVALID_REQUEST")
        _forbid_admin(current_user)
        await _bind_identity(db, current_user, issuer, subject, email)
        await db.commit()
        await audit(
            db,
            get_config(),
            audit_mod.SSO_BOUND,
            user_id=current_user.id,
            request=request,
            meta={"via": "bind-start", "issuer": issuer},
        )
        return {"status": "bound", "bound": True}

    identity = await _identity_by_subject(db, issuer, subject)
    if identity is not None:
        user = await db.get(User, identity.user_id)
        if user is None:
            raise account_error(400, "SSO_INVALID_REQUEST")
        _forbid_admin(user)
        assert_login_allowed(user)
        identity.last_login_at = _now()
        if email and identity.email_at_bind != email:
            identity.email_at_bind = email
        await db.commit()
        return await _tokens_for(db, user, request=request, via="bound")

    # Unbound identity: never merge by email. Issue a bind ticket and let
    # the user choose binding an existing account or creating a new one.
    matched = await _user_by_email(db, email)
    config = get_config()
    raw, ttl = await issue_bind_ticket(
        db,
        config,
        claims={
            "issuer": issuer,
            "subject": subject,
            "email": email,
            "name": name,
            "email_verified": email_verified,
        },
        ip=request_ip(config, request) if request is not None else "",
    )
    return {
        "status": "bind_required",
        "bind_ticket": raw,
        "expires_in": ttl,
        "identity": {"email": email, "name": name, "email_verified": email_verified},
        "email_match": matched is not None,
        "has_email_conflict": matched is not None,
    }


async def _ticket_claims(db: AsyncSession, raw_ticket: str) -> tuple[Any, str, str, str, str]:
    raw = (raw_ticket or "").strip()
    ticket, claims = await load_bind_ticket(db, raw, config=get_config())
    issuer = str(claims.get("iss") or "").strip().rstrip("/")
    subject = str(claims.get("sub") or "").strip()
    email = normalize_email(str(claims.get("email") or ""))
    name = str(claims.get("name") or "")[:100]
    if not issuer or not subject:
        raise account_error(400, "SSO_BIND_TICKET_INVALID")
    return ticket, issuer, subject, email, name


async def bind_existing(
    db: AsyncSession,
    request,
    *,
    bind_ticket: str,
    username: str,
    password: str,
    captcha_id: str = "",
    captcha_code: str = "",
) -> dict[str, Any]:
    require_sso_ready()
    config = get_config()
    _ticket, issuer, subject, email, _name = await _ticket_claims(db, bind_ticket)
    # Password + lockout + captcha + approval + admin ban, same checks as
    # password login. A wrong password leaves the ticket unconsumed.
    user = await verify_bind_target(
        db,
        config,
        request,
        username=username,
        password=password,
        captcha_id=captcha_id or "",
        captcha_code=captcha_code or "",
        forbid_admin=True,
        login_purpose="sso_bind",
        device_name="SSO",
    )
    await _bind_identity(db, user, issuer, subject, email)
    await consume_bind_ticket(db, bind_ticket.strip(), config=config, commit=False)
    body = await _tokens_for(db, user, request=request, via="bind-existing")
    await audit(
        db,
        config,
        audit_mod.SSO_BOUND,
        user_id=user.id,
        request=request,
        meta={"via": "bind-existing", "issuer": issuer},
    )
    return body


def _username_seed(email: str) -> str:
    local = _USERNAME_KEEP.sub("", (email or "").split("@", 1)[0])
    local = _LEADING_SEP.sub("", local) or "user"
    local = local[:40]
    if _ADMIN_LIKE.search(local):
        local = f"u_{local}"[:40]
    if len(local) < 3:
        local = f"{local}user"
    if _USERNAME_OK.fullmatch(local) is None:
        return "user"
    return local


async def _unique_username(db: AsyncSession, email: str) -> str:
    seed = _username_seed(email)
    candidates = [seed] + [f"{seed[:44]}_{i}"[:50] for i in range(2, 50)]
    for candidate in candidates:
        if _USERNAME_OK.fullmatch(candidate) and not _ADMIN_LIKE.search(candidate):
            taken = await db.scalar(select(User).where(User.username == candidate))
            if taken is None:
                return candidate
    return f"u_{secrets.token_hex(6)}"


async def create_account(
    db: AsyncSession, request, *, bind_ticket: str
) -> dict[str, Any]:
    """Create a local account from a bind ticket.

    No email or image captcha: the IdP already verified the identity.
    The existing approval switch still applies — with approval on, the
    account (and its binding) is created pending and no token is issued.
    """
    require_sso_ready()
    config = get_config()
    _ticket, issuer, subject, email, name = await _ticket_claims(db, bind_ticket)
    if not email:
        raise account_error(403, "SSO_EMAIL_REQUIRED")
    if not email_allowed(config, email):
        allowed = ", ".join(config.allowed_email_domains)
        raise account_error(400, "EMAIL_DOMAIN_NOT_ALLOWED", params={"allowed": allowed})
    if await _identity_by_subject(db, issuer, subject) is not None:
        raise account_error(409, "SSO_IDENTITY_ALREADY_BOUND")
    if await _user_by_email(db, email) is not None:
        # Ticket stays unconsumed so the user can switch to bind-existing.
        raise account_error(409, "SSO_EMAIL_CONFLICT")
    # SSO routes do not pass through account_get_db, so refresh the
    # approval switch from app_settings before provisioning.
    registration = await get_registration_settings(db)
    config.require_approval = registration["requireApproval"]
    user = await provision_user(
        db,
        config,
        username=await _unique_username(db, email),
        email=email,
        full_name=name or None,
        source="sso",
        password_set=False,
        commit=False,
    )
    await _bind_identity(db, user, issuer, subject, email)
    await consume_bind_ticket(db, bind_ticket.strip(), config=config, commit=False)
    if (user.approval_status or "").strip().lower() == "pending":
        await db.commit()
        await db.refresh(user)
        await notify_admins_pending(config, user, via="sso")
        await audit(
            db,
            config,
            audit_mod.SSO_BOUND,
            user_id=user.id,
            request=request,
            meta={"via": "create-account", "issuer": issuer, "pending": True},
        )
        return {"status": "pending", "user": _user_public(user)}
    body = await _tokens_for(db, user, request=request, via="create-account")
    await audit(
        db,
        config,
        audit_mod.SSO_BOUND,
        user_id=user.id,
        request=request,
        meta={"via": "create-account", "issuer": issuer},
    )
    return body
