"""Mount account-kit for perio-chart (minimal host, dental-style).

Avatar / 2FA / WeChat stay off, and perio is not an SSO IdP. The SSO
relying party (course IdP) lives host-side in app.sso_service; it reuses
account-kit's bind tickets and token issuing but never merges accounts
by email. Image captcha after repeated login
failures stays on. Registration switches live in app_settings: the
approval flag is refreshed into the kit config on every account request
and open/closed registration is enforced in before_register.
"""

from __future__ import annotations

import ipaddress

from fastapi import HTTPException

from account_kit import mount_account
from account_kit.config import AccountKitConfig, SmtpConfig, get_config
from app.config import settings
from app.db import async_session_maker
from app.settings_store import get_registration_settings
from app.sync_auth import revoke_all_user_sync_devices


def client_ip(request) -> str:
    """Peer address; behind our own nginx (private/loopback peer) use X-Real-IP."""
    client = getattr(request, "client", None)
    peer = getattr(client, "host", "") or ""
    forwarded = (request.headers.get("x-real-ip") or "").strip()
    if forwarded and _is_internal(peer):
        return forwarded
    return peer


def _is_internal(host: str) -> bool:
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    return addr.is_private or addr.is_loopback


async def _before_register(request) -> None:
    async with async_session_maker() as db:
        registration = await get_registration_settings(db)
    if not registration["allowRegister"]:
        raise HTTPException(status_code=403, detail="注册未开放")


async def account_get_db():
    # Refresh the approval switch from app_settings so admin toggles take
    # effect without a restart (kit reads config.require_approval live).
    try:
        async with async_session_maker() as db:
            registration = await get_registration_settings(db)
        get_config().require_approval = registration["requireApproval"]
    except Exception:
        pass
    async with async_session_maker() as session:
        yield session


async def _on_password_changed(db, user) -> None:
    # Caller (account-kit service) commits right after this hook returns.
    await revoke_all_user_sync_devices(db, user.id, reason="password_changed")


async def _on_deleted(db, user) -> None:
    # Caller (account-kit service) commits right after this hook returns.
    await revoke_all_user_sync_devices(db, user.id, reason="account_deleted")


async def _on_audit(_db, event: str, user_id, meta: dict) -> None:
    if user_id is None:
        return
    reason = None
    if event == "logout" and meta.get("all_devices") is True:
        reason = "logout_all"
    elif event == "admin_user_updated":
        changes = meta.get("changes") or {}
        is_active = changes.get("is_active")
        approval = changes.get("approval_status")
        if (
            isinstance(is_active, (list, tuple))
            and len(is_active) == 2
            and is_active[0] is True
            and is_active[1] is False
        ) or (
            isinstance(approval, (list, tuple))
            and len(approval) == 2
            and approval[0] == "approved"
            and approval[1] != "approved"
        ):
            reason = "account_disabled"
    elif event == "admin_user_rejected":
        if meta.get("from") == "approved" and meta.get("to") != "approved":
            reason = "account_disabled"
    if reason is None:
        return
    # Use a standalone session because audit() is typically called after
    # the caller's commit (or outside a writable transaction).
    async with async_session_maker() as own_db:
        await revoke_all_user_sync_devices(own_db, user_id, reason=reason)
        await own_db.commit()


def mount_perio_account(app) -> None:
    mount_account(
        app,
        account_get_db,
        AccountKitConfig(
            jwt_secret=settings.JWT_SECRET,
            secret_key=settings.SECRET_KEY or settings.JWT_SECRET,
            brand_name="Perio Chart",
            session_mode="stateless",
            two_factor_enabled=False,
            two_factor_email_enabled=False,
            role_change_enabled=False,
            avatar_enabled=False,
            change_password_require_email_code=False,
            require_approval=settings.PERIO_REQUIRE_APPROVAL,
            register_email_code_required=settings.PERIO_REQUIRE_EMAIL_CODE,
            # Off so the bootstrap admin may literally be named "admin";
            # the single-admin unique index still prevents a second admin.
            forbid_admin_like_usernames=False,
            api_prefix="/api/v1/auth",
            admin_prefix="/api/v1/admin/account",
            before_register=_before_register,
            on_password_changed=_on_password_changed,
            on_deleted=_on_deleted,
            on_audit=_on_audit,
            captcha_builtin=True,
            captcha_fail_threshold=3,
            captcha_fail_window_seconds=900,
            client_ip=client_ip,
            # db on PostgreSQL (shared across workers); memory on
            # SQLite, whose single process cannot run the kit's
            # PostgreSQL counter/captcha SQL. See app.config.
            state_backend=settings.auth_state_backend,
            profile_email_change="verify",
            refresh_token_enabled=False,
            self_delete_enabled=False,
            logout_enabled=True,
            audit_log_enabled=True,
            default_locale="zh-CN",
            supported_locales=("zh-CN", "en"),
            wechat_enabled=False,
            sso_idp_enabled=False,
            # Host SSO never auto-links by email; keep the kit switch off
            # too so no future kit path can silently merge accounts.
            sso_email_auto_link=False,
            approval_emails_enabled=settings.smtp_configured,
            public_base_url=settings.PUBLIC_BASE_URL,
            smtp=SmtpConfig(
                host=settings.SMTP_HOST,
                port=settings.SMTP_PORT,
                user=settings.SMTP_USER,
                password=settings.SMTP_PASSWORD,
                from_email=settings.SMTP_FROM_EMAIL,
                tls=settings.SMTP_TLS,
            ),
        ),
    )
