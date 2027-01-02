from __future__ import annotations

import os
from typing import Optional
from urllib.parse import quote

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # PERIO_ENV_FILE lets the standalone (Windows) entry point point at
    # the .env inside the data directory; Docker/dev keep ./.env.
    # Real environment variables win over the env file either way.
    model_config = SettingsConfigDict(
        env_file=os.environ.get("PERIO_ENV_FILE", ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Database: DATABASE_URL wins; otherwise assembled from POSTGRES_*.
    # Standalone deployments set DATABASE_URL=sqlite+aiosqlite:///<abs path>.
    DATABASE_URL: Optional[str] = None
    POSTGRES_HOST: str = "db"
    POSTGRES_PORT: int = 5432
    POSTGRES_DB: str = "perio"
    POSTGRES_USER: str = "perio"
    POSTGRES_PASSWORD: str = ""

    # account-kit secrets. JWT_SECRET is required outside local dev;
    # the dev default keeps `uvicorn --reload` usable without a .env.
    # The standalone entry refuses to start with the dev default.
    JWT_SECRET: str = "dev-only-change-me"
    SECRET_KEY: str = ""

    # First admin (only created while no admin exists; see app.cli).
    # Standalone installs create the admin in the /setup wizard instead.
    BOOTSTRAP_ADMIN_USERNAME: str = ""
    BOOTSTRAP_ADMIN_EMAIL: str = ""
    BOOTSTRAP_ADMIN_PASSWORD: str = ""

    # Registration defaults; runtime values live in app_settings and are
    # editable from the admin panel. Env only seeds the first value.
    PERIO_ALLOW_REGISTER: bool = True
    PERIO_REQUIRE_APPROVAL: bool = False
    # Registration email-code verification, on by default (needs SMTP_*).
    # Intranet deployments without outbound mail set false; email stays
    # required either way, just unverified when off. Unlike the two
    # switches above this one is env-owned (the /setup wizard rewrites
    # it in .env); changing it needs a restart.
    PERIO_REQUIRE_EMAIL_CODE: bool = True

    # SMTP for account-kit email codes (only needed when
    # PERIO_REQUIRE_EMAIL_CODE=true, and for password reset by email).
    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM_EMAIL: str = ""
    SMTP_TLS: bool = True

    # Installer packages served by /api/downloads (compose mounts
    # ./downloads read-only here; drop new .exe/.apk files in, no restart).
    DOWNLOAD_PATH: str = "/app/downloads"

    # DSL extension storage & trust configuration (.pdslx packages).
    PERIO_DSL_EXT_DIR: str = ""
    # Optional organization-owned Ed25519 public keys (JSON object
    # {"keyId":"base64OrHex"} or comma-separated keyId=base64OrHex).
    # Packages verified via these keys are explicitly labeled `trust_level='custom'`.
    PERIO_EXTRA_EXT_PUBKEYS: str = ""
    # Optional comma-separated registry URLs (domestic mirror first, GitHub Release fallback).
    PERIO_DSL_EXT_REGISTRY_URLS: str = ""

    # Admin backup/restore (app.backup_service). Web/Docker: backups
    # and backup-settings.json live in PERIO_BACKUP_DIR (mount a
    # volume there); the admin may only switch to a directory listed
    # in PERIO_BACKUP_ALLOWED_DIRS (comma-separated whitelist, the
    # default directory is always allowed). Desktop standalone keeps
    # settings in <data_dir>/backup-settings.json and defaults the
    # backup directory to <data_dir>/backups, ignoring these two.
    PERIO_BACKUP_DIR: str = "/app/backups"
    PERIO_BACKUP_ALLOWED_DIRS: str = ""

    PUBLIC_BASE_URL: str = ""
    CORS_ORIGINS: str = ""

    # SSO relying party (course IdP). All five must be set for SSO to be
    # enabled; SSO_ENABLED=false (or a missing secret) hides the frontend
    # button and rejects every SSO endpoint. Local login always stays.
    SSO_ENABLED: bool = False
    SSO_ISSUER: str = ""
    SSO_CLIENT_ID: str = ""
    SSO_CLIENT_SECRET: str = ""
    SSO_REDIRECT_URI: str = ""

    # --- Standalone (single-machine / Windows service) -----------------
    # PERIO_STANDALONE=1 is set by app.standalone before settings load.
    # It enables the /setup wizard, same-origin static hosting and the
    # uninitialized gate; Docker deployments never set it.
    PERIO_STANDALONE: bool = False
    # Writable data directory (db, .env, logs, backups). Empty means the
    # standalone entry resolves the platform default
    # (C:\ProgramData\PerioChart on Windows).
    PERIO_DATA_DIR: str = ""
    # Listen address for the standalone server (Docker uses uvicorn CLI).
    PERIO_HOST: str = "0.0.0.0"
    PERIO_PORT: int = 8080
    # Built frontend directories; empty means auto-detect (PyInstaller
    # bundle first, then the monorepo apps/*/dist in a source checkout).
    PERIO_WEB_DIST: str = ""
    PERIO_WEBSITE_DIST: str = ""
    # account-kit rate-limit/captcha state: "db" (Postgres raw SQL) or
    # "memory". Empty derives from the database dialect: SQLite must use
    # memory (the db backend speaks PostgreSQL), Postgres keeps db.
    AUTH_STATE_BACKEND: str = ""

    # Desktop sync master switch & OAuth/PKCE parameters
    SYNC_ENABLED: bool = False  # Phase 1-3 开发完成灰度时置 True
    SYNC_OAUTH_CLIENT_ID: str = "perio-chart-desktop"
    SYNC_AUTH_CODE_TTL_SECONDS: int = 60
    SYNC_ACCESS_TOKEN_TTL_SECONDS: int = 900       # 15 min
    SYNC_REFRESH_TOKEN_SLIDING_DAYS: int = 30
    SYNC_REFRESH_TOKEN_MAX_DAYS: int = 90
    SYNC_REFRESH_GRACE_SECONDS: int = 20           # 15-30s weak-network retry window
    SYNC_OAUTH_SESSION_TTL_SECONDS: int = 600      # authorize -> confirm browser cookie TTL

    # Changelog & maintenance (retention default seeded into app_settings)
    SYNC_CHANGELOG_RETENTION_DAYS: int = 90
    SYNC_CHANGELOG_COMPACT_AFTER_HOURS: int = 24
    SYNC_CHANGELOG_MAX_ROWS_PER_OWNER: int = 50000
    SYNC_CHANGELOG_COMPACT_TRIGGER_ROWS: int = 10000
    SYNC_IDEMPOTENCY_RETENTION_DAYS: int = 30

    # Sync API limits
    SYNC_PUSH_MAX_MUTATIONS: int = 50
    SYNC_PUSH_MAX_BYTES: int = 524288              # 512 KiB
    SYNC_PULL_DEFAULT_LIMIT: int = 200
    SYNC_PULL_MAX_LIMIT: int = 500
    SYNC_SNAPSHOT_DEFAULT_LIMIT: int = 200
    SYNC_SNAPSHOT_MAX_LIMIT: int = 500

    # Web/Desktop-relay Voice ASR (D3A: server-managed key only, no BYOK;
    # D7C: quotas + per-user admin whitelist default OFF).
    VOICE_ASR_RELAY_ENABLED: bool = False
    DASHSCOPE_API_KEY: str = ""
    VOICE_ASR_UPSTREAM_URL: str = "wss://dashscope.aliyuncs.com/api-ws/v1/inference/"
    VOICE_ASR_VOCABULARY_ID: str = "vocab-perio4-dd2cacae4dac4e349ae27dd75fca0643"
    VOICE_ASR_MAX_CONCURRENCY: int = 1
    VOICE_ASR_MAX_SESSION_SECONDS: int = 1800      # 30 min
    VOICE_ASR_DAILY_MINUTES_LIMIT: int = 30        # 30 min per user per UTC day
    VOICE_ASR_IDLE_TIMEOUT_SECONDS: int = 45
    VOICE_ASR_TICKET_TTL_SECONDS: int = 30

    @model_validator(mode="after")
    def assemble_db_url(self) -> "Settings":
        if not self.DATABASE_URL:
            user = quote(self.POSTGRES_USER, safe="")
            password = quote(self.POSTGRES_PASSWORD, safe="")
            auth = f"{user}:{password}" if password else user
            self.DATABASE_URL = (
                f"postgresql+asyncpg://{auth}@{self.POSTGRES_HOST}:"
                f"{self.POSTGRES_PORT}/{self.POSTGRES_DB}"
            )
        return self

    @property
    def smtp_configured(self) -> bool:
        return bool(self.SMTP_HOST.strip())

    @property
    def voice_asr_available(self) -> bool:
        return bool(self.VOICE_ASR_RELAY_ENABLED and self.DASHSCOPE_API_KEY.strip())

    @property
    def is_sqlite(self) -> bool:
        return (self.DATABASE_URL or "").startswith("sqlite")

    @property
    def auth_state_backend(self) -> str:
        value = self.AUTH_STATE_BACKEND.strip().lower()
        if value in ("db", "memory"):
            return value
        return "memory" if self.is_sqlite else "db"


settings = Settings()
