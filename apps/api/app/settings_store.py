"""Runtime settings in app_settings (registration switches).

Env vars only seed the first value; afterwards the admin panel owns them.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import AppSetting

KEY_ALLOW_REGISTER = "allow_register"
KEY_REQUIRE_APPROVAL = "require_approval"
KEY_SYNC_CHANGELOG_RETENTION_DAYS = "sync_changelog_retention_days"


async def get_registration_settings(db: AsyncSession) -> dict[str, bool]:
    rows = (await db.execute(select(AppSetting))).scalars().all()
    values = {row.key: row.value for row in rows}
    return {
        "allowRegister": bool(values.get(KEY_ALLOW_REGISTER, settings.PERIO_ALLOW_REGISTER)),
        "requireApproval": bool(
            values.get(KEY_REQUIRE_APPROVAL, settings.PERIO_REQUIRE_APPROVAL)
        ),
    }


async def get_admin_settings(db: AsyncSession) -> dict[str, bool | int]:
    rows = (await db.execute(select(AppSetting))).scalars().all()
    values = {row.key: row.value for row in rows}
    retention_raw = values.get(
        KEY_SYNC_CHANGELOG_RETENTION_DAYS, settings.SYNC_CHANGELOG_RETENTION_DAYS
    )
    return {
        "allowRegister": bool(values.get(KEY_ALLOW_REGISTER, settings.PERIO_ALLOW_REGISTER)),
        "requireApproval": bool(
            values.get(KEY_REQUIRE_APPROVAL, settings.PERIO_REQUIRE_APPROVAL)
        ),
        "syncChangelogRetentionDays": int(retention_raw),
    }


async def get_sync_changelog_retention_days(db: AsyncSession) -> int:
    row = await db.get(AppSetting, KEY_SYNC_CHANGELOG_RETENTION_DAYS)
    if row is None or row.value is None:
        return int(settings.SYNC_CHANGELOG_RETENTION_DAYS)
    return int(row.value)


async def update_registration_settings(
    db: AsyncSession,
    *,
    allow_register=None,
    require_approval=None,
    sync_changelog_retention_days=None,
) -> dict[str, bool | int]:
    updates: dict[str, bool | int] = {}
    if allow_register is not None:
        updates[KEY_ALLOW_REGISTER] = bool(allow_register)
    if require_approval is not None:
        updates[KEY_REQUIRE_APPROVAL] = bool(require_approval)
    if sync_changelog_retention_days is not None:
        updates[KEY_SYNC_CHANGELOG_RETENTION_DAYS] = int(sync_changelog_retention_days)
    now = datetime.now(timezone.utc)
    for key, value in updates.items():
        row = await db.get(AppSetting, key)
        if row is None:
            db.add(AppSetting(key=key, value=value, updated_at=now))
        else:
            row.value = value
            row.updated_at = now
    await db.commit()
    return await get_admin_settings(db)
