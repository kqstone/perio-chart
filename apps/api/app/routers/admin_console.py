"""Independent /admin/ console: page, session, status, users, desktop ops.

The console shell is served by FastAPI itself (same precedent as the
/setup wizard) so Docker nginx and the standalone static host share
one /admin/ with no extra frontend build. All data comes from JSON
APIs; mode/capability metadata drives what the shell renders.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import socket
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from account_kit.approval import provision_user
from account_kit.config import get_config
from account_kit.deps import require_admin, user_from_access_token
from account_kit.i18n import AccountError
from account_kit.models import User
from account_kit.service import get_user_by_id
from app import error_log
from app.admin_auth import (
    ADMIN_COOKIE,
    admin_cookie_value_for,
    clear_admin_cookie,
    consume_exchange_code,
    issue_exchange_code,
    note_revoked,
    revocation_threshold,
    set_admin_cookie,
)
from app.admin_page import ADMIN_HTML
from app.config import settings
from app.db import get_db
from app.models import AppSetting, Chart, Patient, SyncChangelog, SyncDevice
from app.role_guard import safe_next
from app.setup_wizard import is_local_request
from app.sync_auth import revoke_all_user_sync_devices

logger = logging.getLogger(__name__)
router = APIRouter(tags=["admin-console"])

_STARTED_AT = time.time()
_VERSION = os.environ.get("PERIO_VERSION", "").strip() or "0.1.0"


def _mode() -> str:
    return "desktop" if settings.PERIO_STANDALONE else "web"


def _data_dir() -> Path | None:
    return Path(settings.PERIO_DATA_DIR) if settings.PERIO_DATA_DIR else None


# --- page + meta -----------------------------------------------------------


@router.get("/admin", include_in_schema=False)
async def admin_redirect():
    return RedirectResponse(url="/admin/", status_code=307)


@router.get("/admin/", include_in_schema=False)
async def admin_page():
    return HTMLResponse(
        ADMIN_HTML,
        headers={
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": (
                "default-src 'none'; script-src 'unsafe-inline'; "
                "style-src 'unsafe-inline'; connect-src 'self'; "
                "img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"
            ),
        },
    )


async def _optional_user(request: Request, db: AsyncSession):
    auth = request.headers.get("authorization") or ""
    raw = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    if not raw:
        raw = request.cookies.get(ADMIN_COOKIE) or ""
    if not raw:
        return None
    try:
        return await user_from_access_token(db, raw)
    except AccountError:
        return None


@router.get("/api/admin/meta")
async def admin_meta(request: Request, db: AsyncSession = Depends(get_db)):
    user = await _optional_user(request, db)
    return {
        "mode": _mode(),
        "version": _VERSION,
        "desktopExchangeAvailable": bool(
            settings.PERIO_STANDALONE and is_local_request(request)
        ),
        "user": (
            {"id": str(user.id), "username": user.username,
             "email": user.email, "is_admin": bool(user.is_admin)}
            if user is not None
            else None
        ),
    }


# --- session (web login mirror + desktop exchange) -------------------------


class SessionPayload(BaseModel):
    next: str | None = Field(default=None, max_length=512)


@router.post("/api/admin/session")
async def create_admin_session(
    payload: SessionPayload,
    request: Request,
    admin=Depends(require_admin),
):
    """Mirror a Bearer admin login into the HttpOnly cookie.

    Returns the server-validated next target (cross-domain or
    external values fall back to /admin/).
    """
    res = JSONResponse(
        {
            "ok": True,
            "user": {"id": str(admin.id), "username": admin.username,
                     "email": admin.email, "is_admin": True},
            "next": safe_next(payload.next, is_admin=True),
        }
    )
    auth = request.headers.get("authorization") or ""
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
    set_admin_cookie(res, request, token or admin_cookie_value_for(admin))
    return res


@router.delete("/api/admin/session")
async def delete_admin_session(request: Request):
    res = JSONResponse({"ok": True})
    clear_admin_cookie(res, request)
    return res


def _require_desktop_local(request: Request) -> None:
    # Web mode: the exchange channel does not exist at all.
    if not settings.PERIO_STANDALONE:
        raise HTTPException(status_code=404, detail="not found")
    if not is_local_request(request):
        raise HTTPException(
            status_code=403,
            detail="桌面免登录仅限服务器本机（回环）来源",
        )
    origin = (request.headers.get("origin") or "").strip().lower()
    if origin and not (
        origin.startswith("http://127.0.0.1")
        or origin.startswith("http://localhost")
        or origin.startswith("http://[::1]")
    ):
        raise HTTPException(status_code=403, detail="桌面免登录仅限本机页面来源")


@router.post("/api/admin/desktop/code")
async def desktop_code(request: Request):
    _require_desktop_local(request)
    return {"code": issue_exchange_code(), "expiresIn": 60}


class ExchangePayload(BaseModel):
    code: str = Field(min_length=1, max_length=256)


@router.post("/api/admin/desktop/exchange")
async def desktop_exchange(
    payload: ExchangePayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    _require_desktop_local(request)
    if not consume_exchange_code(payload.code):
        raise HTTPException(status_code=401, detail="兑换码无效或已过期")
    admin = (
        await db.execute(select(User).where(User.is_admin.is_(True)))
    ).scalars().first()
    if admin is None:
        raise HTTPException(status_code=409, detail="尚未完成首次设置")
    res = JSONResponse(
        {"ok": True, "user": {"id": str(admin.id),
                              "username": admin.username,
                              "email": admin.email, "is_admin": True}}
    )
    set_admin_cookie(res, request, admin_cookie_value_for(admin))
    logger.info("desktop admin session exchanged for %s", admin.username)
    return res


# --- system status ----------------------------------------------------------


def _lan_addresses(port: int) -> list[str]:
    hosts = {"127.0.0.1"}
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            hosts.add(info[4][0])
    except OSError:
        pass
    return [f"http://{h}:{port}" for h in sorted(hosts)]


@router.get("/api/admin/status")
async def admin_status(
    request: Request,
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    desktop = bool(settings.PERIO_STANDALONE)
    db_ok = True
    db_size = None
    try:
        await db.execute(text("SELECT 1"))
        if settings.is_sqlite:
            url = settings.DATABASE_URL or ""
            raw = url.split(":///", 1)[-1] if ":///" in url else ""
            if raw and raw != ":memory:" and Path(raw).is_file():
                db_size = Path(raw).stat().st_size
        else:
            db_size = await db.scalar(
                text("SELECT pg_database_size(current_database())")
            )
    except Exception:
        db_ok = False

    disk = None
    disk_path = _data_dir() or Path.cwd()
    try:
        usage = shutil.disk_usage(disk_path)
        disk = {"total": usage.total, "free": usage.free,
                "used": usage.used}
    except OSError:
        pass

    async def count(stmt) -> int:
        return int(await db.scalar(stmt) or 0)

    users = {
        "total": await count(select(func.count()).select_from(User)),
        "admins": await count(
            select(func.count()).select_from(User).where(User.is_admin.is_(True))
        ),
        "pending": await count(
            select(func.count()).select_from(User).where(
                User.approval_status == "pending"
            )
        ),
        "disabled": await count(
            select(func.count()).select_from(User).where(User.is_active.is_(False))
        ),
    }
    sync = {
        "enabled": bool(settings.SYNC_ENABLED),
        "devicesActive": await count(
            select(func.count()).select_from(SyncDevice).where(
                SyncDevice.revoked_at.is_(None)
            )
        ),
        "devicesRevoked": await count(
            select(func.count()).select_from(SyncDevice).where(
                SyncDevice.revoked_at.is_not(None)
            )
        ),
        "changelogRows": await count(
            select(func.count()).select_from(SyncChangelog)
        ),
    }
    if desktop:
        listen = {"host": settings.PERIO_HOST, "port": settings.PERIO_PORT}
        addresses = _lan_addresses(settings.PERIO_PORT)
    else:
        listen = {"host": None, "port": None}
        base = settings.PUBLIC_BASE_URL.rstrip("/") or str(request.base_url).rstrip("/")
        addresses = [base]
    return {
        "mode": _mode(),
        "version": _VERSION,
        "startedAt": datetime.fromtimestamp(
            _STARTED_AT, tz=timezone.utc
        ).isoformat(),
        "uptimeSeconds": int(time.time() - _STARTED_AT),
        "listen": listen,
        "addresses": addresses,
        "database": {
            "type": "sqlite" if settings.is_sqlite else "postgresql",
            "ok": db_ok,
            "sizeBytes": int(db_size) if db_size is not None else None,
        },
        "disk": disk,
        "dataDir": str(_data_dir()) if desktop and _data_dir() else None,
        "users": users,
        "sync": sync,
        "patients": await count(
            select(func.count()).select_from(Patient).where(
                Patient.deleted_at.is_(None)
            )
        ),
        "charts": await count(
            select(func.count()).select_from(Chart).where(
                Chart.deleted_at.is_(None)
            )
        ),
        "errorLogs": error_log.recent(50),
    }


# --- user management extras -------------------------------------------------


class CreateUserPayload(BaseModel):
    username: str = Field(min_length=1, max_length=50)
    email: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=1, max_length=256)
    full_name: str | None = Field(default=None, max_length=100)


@router.post("/api/admin/users", status_code=201)
async def admin_create_user(
    payload: CreateUserPayload,
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Create an approved normal user (admins are never created here)."""
    try:
        user = await provision_user(
            db,
            get_config(),
            username=payload.username.strip(),
            email=payload.email.strip(),
            password=payload.password,
            full_name=(payload.full_name or "").strip() or None,
            source="admin",
        )
    except AccountError as exc:
        raise HTTPException(
            status_code=exc.status_code, detail=str(exc.detail)
        ) from exc
    return {
        "id": str(user.id), "username": user.username, "email": user.email,
        "is_admin": False, "is_active": bool(user.is_active),
        "approval_status": user.approval_status,
    }


@router.post("/api/admin/users/{user_id}/revoke-sessions")
async def admin_revoke_sessions(
    user_id: uuid.UUID,
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    user = await get_user_by_id(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    devices = await revoke_all_user_sync_devices(
        db, user_id, reason="admin_revoked"
    )
    try:
        from account_kit.tokens import revoke_user_tokens

        await revoke_user_tokens(db, user_id, "admin_revoked")
    except Exception:
        pass
    user.current_session_id = None
    threshold = revocation_threshold()
    key = f"revoked_exp_before:{user_id}"
    row = await db.get(AppSetting, key)
    now = datetime.now(timezone.utc)
    if row is None:
        db.add(AppSetting(key=key, value=threshold, updated_at=now))
    else:
        row.value = threshold
        row.updated_at = now
    await db.commit()
    note_revoked(user_id, threshold)
    return {"ok": True, "devicesRevoked": devices}


# --- desktop operations -----------------------------------------------------


class PortCheckPayload(BaseModel):
    host: str = Field(default="0.0.0.0", max_length=64)
    port: int = Field(ge=1, le=65535)


def _require_desktop() -> None:
    if not settings.PERIO_STANDALONE:
        raise HTTPException(status_code=404, detail="not found")


def _port_available(host: str, port: int) -> bool:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


@router.post("/api/admin/desktop/port-check")
async def desktop_port_check(
    payload: PortCheckPayload, _admin=Depends(require_admin)
):
    _require_desktop()
    if payload.host not in ("0.0.0.0", "127.0.0.1"):
        raise HTTPException(status_code=400, detail="监听地址只能选 0.0.0.0 或 127.0.0.1")
    current = (
        payload.host == settings.PERIO_HOST and payload.port == settings.PERIO_PORT
    )
    return {
        "available": current or _port_available(payload.host, payload.port),
        "current": current,
    }


@router.put("/api/admin/desktop/listen")
async def desktop_listen(
    payload: PortCheckPayload,
    request: Request,
    _admin=Depends(require_admin),
):
    """Persist new listen host/port; applies on service restart.

    A pending marker records the old endpoint so startup can fall
    back to it automatically if the new port turns out occupied.
    """
    _require_desktop()
    _require_desktop_local(request)
    if payload.host not in ("0.0.0.0", "127.0.0.1"):
        raise HTTPException(status_code=400, detail="监听地址只能选 0.0.0.0 或 127.0.0.1")
    current = (
        payload.host == settings.PERIO_HOST and payload.port == settings.PERIO_PORT
    )
    if not current and not _port_available(payload.host, payload.port):
        raise HTTPException(
            status_code=409,
            detail=f"端口 {payload.port} 已被占用，请换一个端口",
        )
    data_dir = _data_dir()
    if data_dir is None:
        raise HTTPException(status_code=500, detail="数据目录未配置")
    from app.env_file import update_env_file

    marker = data_dir / "admin-pending-listen.json"
    marker.write_text(
        json.dumps(
            {
                "oldHost": settings.PERIO_HOST,
                "oldPort": settings.PERIO_PORT,
                "newHost": payload.host,
                "newPort": payload.port,
                "at": datetime.now(timezone.utc).isoformat(),
            }
        ),
        encoding="utf-8",
    )
    update_env_file(
        data_dir / ".env",
        {"PERIO_HOST": payload.host, "PERIO_PORT": str(payload.port)},
    )
    return {
        "ok": True,
        "restartRequired": not current,
        "host": payload.host,
        "port": payload.port,
        "previousHost": settings.PERIO_HOST,
        "previousPort": settings.PERIO_PORT,
    }


@router.post("/api/admin/desktop/backup")
async def desktop_backup(request: Request, _admin=Depends(require_admin)):
    _require_desktop()
    _require_desktop_local(request)
    data_dir = _data_dir()
    if data_dir is None:
        raise HTTPException(status_code=500, detail="数据目录未配置")
    from app.standalone import backup_db

    try:
        dest = backup_db(data_dir, None)
    except SystemExit as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"ok": True, "file": dest.name, "sizeBytes": dest.stat().st_size}


@router.post("/api/admin/desktop/request")
async def desktop_request(
    payload: dict, request: Request, _admin=Depends(require_admin)
):
    """Ask the tray manager to restart the service / open the data dir.

    The service process cannot do either visibly (session 0); the
    manager polls for these request files and consumes them.
    """
    _require_desktop()
    _require_desktop_local(request)
    action = str(payload.get("action") or "")
    if action not in ("restart-service", "open-data-dir"):
        raise HTTPException(status_code=400, detail="未知操作")
    data_dir = _data_dir()
    if data_dir is None:
        raise HTTPException(status_code=500, detail="数据目录未配置")
    (data_dir / f"admin-request-{action}.txt").write_text(
        datetime.now(timezone.utc).isoformat(), encoding="utf-8"
    )
    return {"ok": True, "action": action}
