from __future__ import annotations

import uuid

from account_kit.deps import require_admin
from account_kit.security import hash_password
from account_kit.service import get_user_by_id
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db import get_db
from app.schemas import AdminResetPasswordPayload, AdminSettingsPayload
from app.settings_store import (
    get_admin_settings,
    get_registration_settings,
    set_email_code_required,
    settings_metadata,
    update_registration_settings,
)
from app.sync_auth import revoke_all_user_sync_devices

router = APIRouter(tags=["config"])


@router.get("/api/health")
async def health():
    return {"ok": True}


@router.get("/health")
async def health_root():
    return {"ok": True}


@router.get("/api/config")
async def public_config(db: AsyncSession = Depends(get_db)):
    registration = await get_registration_settings(db)
    return {
        "authMode": "local",
        "allowRegister": registration["allowRegister"],
        "requireApproval": registration["requireApproval"],
        "emailCodeRequired": settings.PERIO_REQUIRE_EMAIL_CODE,
        # When a code is required it needs SMTP to be delivered.
        "emailCodeAvailable": settings.smtp_configured,
        # Standalone intranet installs serve plain HTTP; the frontend
        # can warn that credentials travel unencrypted on the LAN.
        "standalone": settings.PERIO_STANDALONE,
        "insecureHttp": settings.PERIO_STANDALONE,
        # D9A: Web hides voice entry completely when false. Never exposes key.
        "voiceAsrAvailable": settings.voice_asr_available,
    }


async def _settings_body(db: AsyncSession) -> dict:
    current = await get_admin_settings(db)
    return {
        **current,
        "mode": "desktop" if settings.PERIO_STANDALONE else "web",
        "items": settings_metadata(current),
    }


@router.get("/api/admin/settings")
async def admin_settings(_admin=Depends(require_admin), db: AsyncSession = Depends(get_db)):
    return await _settings_body(db)


@router.put("/api/admin/settings")
async def put_admin_settings(
    payload: AdminSettingsPayload,
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    if payload.emailCodeRequired is not None:
        if not settings.PERIO_STANDALONE:
            # Env-owned in web deployments: greyed out in the console,
            # and writes are refused rather than silently ignored.
            raise HTTPException(
                status_code=400,
                detail="注册邮箱验证码由环境变量 PERIO_REQUIRE_EMAIL_CODE 控制，改后重启生效",
            )
        set_email_code_required(payload.emailCodeRequired)
    await update_registration_settings(
        db,
        allow_register=payload.allowRegister,
        require_approval=payload.requireApproval,
        sync_changelog_retention_days=payload.syncChangelogRetentionDays,
        sync_enabled=payload.syncEnabled,
    )
    return await _settings_body(db)


@router.post("/api/admin/users/{user_id}/reset-password")
async def admin_reset_password(
    user_id: uuid.UUID,
    payload: AdminResetPasswordPayload,
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Host endpoint: account-kit admin API has no password reset."""
    user = await get_user_by_id(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    if user.is_admin:
        raise HTTPException(status_code=400, detail="不能重置管理员密码")
    user.hashed_password = hash_password(payload.password)
    user.password_set = True
    user.password_must_change = False
    # Host reset bypasses account-kit's on_password_changed hook, so revoke
    # desktop sync devices explicitly within the same transaction.
    await revoke_all_user_sync_devices(db, user_id, reason="password_changed")
    await db.commit()
    return {"ok": True}
