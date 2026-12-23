"""Runtime settings in app_settings (registration switches).

Env vars only seed the first value; afterwards the admin panel owns them.
The admin console renders from the metadata built here: every item
declares its group, whether it applies immediately or needs a restart,
and whether an env var owns it (greyed out in the UI, write refused).
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import AppSetting

KEY_ALLOW_REGISTER = "allow_register"
KEY_REQUIRE_APPROVAL = "require_approval"
KEY_SYNC_CHANGELOG_RETENTION_DAYS = "sync_changelog_retention_days"
KEY_SYNC_ENABLED = "sync_enabled"


async def _values(db: AsyncSession) -> dict:
    rows = (await db.execute(select(AppSetting))).scalars().all()
    return {row.key: row.value for row in rows}


async def get_registration_settings(db: AsyncSession) -> dict[str, bool]:
    values = await _values(db)
    return {
        "allowRegister": bool(values.get(KEY_ALLOW_REGISTER, settings.PERIO_ALLOW_REGISTER)),
        "requireApproval": bool(
            values.get(KEY_REQUIRE_APPROVAL, settings.PERIO_REQUIRE_APPROVAL)
        ),
    }


async def get_admin_settings(db: AsyncSession) -> dict:
    values = await _values(db)
    retention_raw = values.get(
        KEY_SYNC_CHANGELOG_RETENTION_DAYS, settings.SYNC_CHANGELOG_RETENTION_DAYS
    )
    sync_enabled = values.get(KEY_SYNC_ENABLED)
    return {
        "allowRegister": bool(values.get(KEY_ALLOW_REGISTER, settings.PERIO_ALLOW_REGISTER)),
        "requireApproval": bool(
            values.get(KEY_REQUIRE_APPROVAL, settings.PERIO_REQUIRE_APPROVAL)
        ),
        "syncChangelogRetentionDays": int(retention_raw),
        # Live value wins once toggled in-process; the stored row is
        # what a restart reloads (see load_persisted_runtime_settings).
        "syncEnabled": bool(settings.SYNC_ENABLED)
        if sync_enabled is None
        else bool(sync_enabled),
        "emailCodeRequired": bool(settings.PERIO_REQUIRE_EMAIL_CODE),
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
    sync_enabled=None,
) -> dict:
    updates: dict[str, bool | int] = {}
    if allow_register is not None:
        updates[KEY_ALLOW_REGISTER] = bool(allow_register)
    if require_approval is not None:
        updates[KEY_REQUIRE_APPROVAL] = bool(require_approval)
    if sync_changelog_retention_days is not None:
        updates[KEY_SYNC_CHANGELOG_RETENTION_DAYS] = int(sync_changelog_retention_days)
    if sync_enabled is not None:
        updates[KEY_SYNC_ENABLED] = bool(sync_enabled)
    now = datetime.now(timezone.utc)
    for key, value in updates.items():
        row = await db.get(AppSetting, key)
        if row is None:
            db.add(AppSetting(key=key, value=value, updated_at=now))
        else:
            row.value = value
            row.updated_at = now
    await db.commit()
    if sync_enabled is not None:
        # require_sync_enabled reads the settings attribute per call,
        # so flipping it applies immediately without a restart.
        settings.SYNC_ENABLED = bool(sync_enabled)
    return await get_admin_settings(db)


async def load_persisted_runtime_settings(db: AsyncSession) -> None:
    """Reload admin-owned runtime switches after a restart."""
    values = await _values(db)
    if KEY_SYNC_ENABLED in values and values[KEY_SYNC_ENABLED] is not None:
        settings.SYNC_ENABLED = bool(values[KEY_SYNC_ENABLED])


def set_email_code_required(value: bool) -> None:
    """Desktop only: persist to the data-dir .env and flip live.

    Web deployments keep this env-owned (greyed out, restart to
    change); the standalone install owns its .env file, same as the
    /setup wizard.
    """
    from app.env_file import update_env_file

    if settings.PERIO_DATA_DIR:
        env_path = Path(settings.PERIO_DATA_DIR) / ".env"
        update_env_file(
            env_path, {"PERIO_REQUIRE_EMAIL_CODE": str(bool(value)).lower()}
        )
    settings.PERIO_REQUIRE_EMAIL_CODE = bool(value)
    try:
        from account_kit.config import get_config

        get_config().register_email_code_required = bool(value)
    except Exception:
        pass


def settings_metadata(current: dict) -> list[dict]:
    """Grouped setting items for the /admin/ console (dynamic shell)."""
    desktop = bool(settings.PERIO_STANDALONE)
    mode = "desktop" if desktop else "web"
    items = [
        {
            "key": "allowRegister", "label": "开放注册", "group": "注册与账号",
            "type": "bool", "value": current["allowRegister"],
            "editable": True, "apply": "immediate",
            "envKey": "PERIO_ALLOW_REGISTER", "envOverridden": False,
            "note": "env 只播种初始值，之后以此处为准",
        },
        {
            "key": "requireApproval", "label": "新注册需管理员审批",
            "group": "注册与账号", "type": "bool",
            "value": current["requireApproval"],
            "editable": True, "apply": "immediate",
            "envKey": "PERIO_REQUIRE_APPROVAL", "envOverridden": False,
            "note": "开启后新账号待审批，通过后才能登录",
        },
        {
            "key": "emailCodeRequired", "label": "注册邮箱验证码",
            "group": "注册与账号", "type": "bool",
            "value": current["emailCodeRequired"],
            "editable": desktop,
            "apply": "immediate" if desktop else "restart",
            "envKey": "PERIO_REQUIRE_EMAIL_CODE",
            "envOverridden": not desktop,
            "note": (
                "桌面版可直接改（写入数据目录 .env 并即时生效）；需 SMTP 才能发码"
                if desktop
                else "由环境变量 PERIO_REQUIRE_EMAIL_CODE 控制，改后重启生效；需 SMTP 才能发码"
            ),
        },
        {
            "key": "syncEnabled", "label": "桌面同步开关", "group": "同步",
            "type": "bool", "value": current["syncEnabled"],
            "editable": True, "apply": "immediate",
            "envKey": "SYNC_ENABLED", "envOverridden": False,
            "note": "关闭后桌面客户端不能登录同步；一体包默认开，env 只播种初始值",
        },
        {
            "key": "syncChangelogRetentionDays",
            "label": "同步变更日志保留天数", "group": "同步",
            "type": "int", "value": current["syncChangelogRetentionDays"],
            "editable": True, "apply": "immediate",
            "envKey": "SYNC_CHANGELOG_RETENTION_DAYS", "envOverridden": False,
            "note": "默认 90 天；超期变更由维护任务清理，长期离线设备需全量快照",
            "min": 7, "max": 3650,
        },
    ]
    if desktop:
        items += [
            {
                "key": "listenHost", "label": "监听地址", "group": "桌面运行",
                "type": "select", "value": settings.PERIO_HOST,
                "editable": False, "apply": "restart",
                "envKey": "PERIO_HOST", "envOverridden": False,
                "note": "0.0.0.0 为局域网可访问（默认），127.0.0.1 仅本机；在「桌面运行」页修改",
                "options": ["0.0.0.0", "127.0.0.1"],
            },
            {
                "key": "listenPort", "label": "监听端口", "group": "桌面运行",
                "type": "int", "value": settings.PERIO_PORT,
                "editable": False, "apply": "restart",
                "envKey": "PERIO_PORT", "envOverridden": False,
                "note": "在「桌面运行」页修改；需重启服务，新端口被占用时自动回退旧端口",
                "min": 1, "max": 65535,
            },
            {
                "key": "dataDir", "label": "数据目录", "group": "桌面运行",
                "type": "text", "value": settings.PERIO_DATA_DIR or "",
                "editable": False, "apply": "restart",
                "envKey": "PERIO_DATA_DIR", "envOverridden": True,
                "note": "数据库、日志与备份所在目录；迁移需停服务后手动搬移",
            },
        ]
    else:
        items += [
            {
                "key": "listen", "label": "监听地址/端口", "group": "服务",
                "type": "text",
                "value": settings.PUBLIC_BASE_URL or "由反向代理决定",
                "editable": False, "apply": "restart",
                "envKey": "PUBLIC_BASE_URL", "envOverridden": True,
                "note": "web 部署端口由容器/反向代理管理，此处只读",
            },
            {
                "key": "cookieSecurity", "label": "管理会话 Cookie",
                "group": "安全", "type": "text",
                "value": "HttpOnly · SameSite=Lax · HTTPS 下 Secure",
                "editable": False, "apply": "restart",
                "envKey": "", "envOverridden": True,
                "note": "桌面兑换通道在 web 模式不存在（404）",
            },
            {
                "key": "loginRateLimit", "label": "登录限流/锁定",
                "group": "安全", "type": "text",
                "value": "失败锁定与图形验证码由 account-kit 执行",
                "editable": False, "apply": "restart",
                "envKey": "", "envOverridden": True,
                "note": "管理员登录同样受限流与验证码保护",
            },
        ]
    for item in items:
        item["mode"] = mode
    return items
