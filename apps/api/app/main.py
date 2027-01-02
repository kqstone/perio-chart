from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import error_log
from app.account_kit_host import mount_perio_account
from app.admin_auth import AdminSessionMiddleware
from app.config import settings
from app.routers import (
    admin_console,
    audit,
    charts,
    config,
    downloads,
    dsl_extensions,
    merged_views,
    oauth,
    patients,
    sso,
    sync,
    sync_devices,
    voice,
)

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    error_log.install()
    try:
        from app.db import async_session_maker
        from app.settings_store import load_persisted_runtime_settings

        async with async_session_maker() as db:
            await load_persisted_runtime_settings(db)
    except Exception:
        logger.exception("could not load persisted runtime settings")
    # In-process auto-backup scheduler (desktop default on 02:30,
    # web default off; missed slots catch up at startup). Single
    # worker deployments only, same assumption as SQLite itself.
    from app.backup_service import scheduler_loop

    backup_task = asyncio.create_task(scheduler_loop())
    try:
        yield
    finally:
        backup_task.cancel()
        try:
            await backup_task
        except asyncio.CancelledError:
            pass


app = FastAPI(title="Perio Chart API", version="0.1.0", lifespan=lifespan)
app.add_middleware(AdminSessionMiddleware)

origins = [o.strip() for o in settings.CORS_ORIGINS.split(",") if o.strip()]
if origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

mount_perio_account(app)
app.include_router(admin_console.router)
app.include_router(sso.router)
app.include_router(oauth.router)
app.include_router(sync_devices.router)
app.include_router(sync.router)
app.include_router(config.router)
app.include_router(voice.router)
app.include_router(downloads.router)
app.include_router(dsl_extensions.router)
app.include_router(patients.router)
app.include_router(charts.router)
app.include_router(merged_views.router)
app.include_router(audit.router)
