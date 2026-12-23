from __future__ import annotations

from typing import Optional
from urllib.parse import quote

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Database: DATABASE_URL wins; otherwise assembled from POSTGRES_*.
    DATABASE_URL: Optional[str] = None
    POSTGRES_HOST: str = "db"
    POSTGRES_PORT: int = 5432
    POSTGRES_DB: str = "perio"
    POSTGRES_USER: str = "perio"
    POSTGRES_PASSWORD: str = ""

    # account-kit secrets. JWT_SECRET is required outside local dev;
    # the dev default keeps `uvicorn --reload` usable without a .env.
    JWT_SECRET: str = "dev-only-change-me"
    SECRET_KEY: str = ""

    # First admin (only created while no admin exists; see app.cli).
    BOOTSTRAP_ADMIN_USERNAME: str = ""
    BOOTSTRAP_ADMIN_EMAIL: str = ""
    BOOTSTRAP_ADMIN_PASSWORD: str = ""

    # Registration defaults; runtime values live in app_settings and are
    # editable from the admin panel. Env only seeds the first value.
    PERIO_ALLOW_REGISTER: bool = True
    PERIO_REQUIRE_APPROVAL: bool = False
    # Registration email-code verification, on by default (needs SMTP_*).
    # Intranet deployments without outbound mail set false; email stays
    # required either way, just unverified when off.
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


settings = Settings()
