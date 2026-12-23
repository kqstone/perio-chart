from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.account_kit_host import mount_perio_account
from app.config import settings
from app.routers import audit, charts, config, downloads, oauth, patients, sso, sync, sync_devices

app = FastAPI(title="Perio Chart API", version="0.1.0")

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
app.include_router(sso.router)
app.include_router(oauth.router)
app.include_router(sync_devices.router)
app.include_router(sync.router)
app.include_router(config.router)
app.include_router(downloads.router)
app.include_router(patients.router)
app.include_router(charts.router)
app.include_router(audit.router)
