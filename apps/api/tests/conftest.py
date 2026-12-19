"""Integration tests against a real PostgreSQL (TEST_DATABASE_URL).

The test database is dropped/recreated once per session and both Alembic
chains are applied, so migrations are exercised exactly as in production.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import asyncpg
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.engine import make_url

API_DIR = Path(__file__).resolve().parents[1]
TEST_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql+asyncpg://perio@127.0.0.1:55432/perio_test",
)
os.environ["DATABASE_URL"] = TEST_URL
os.environ.setdefault("JWT_SECRET", "test-secret")
os.environ.setdefault("BOOTSTRAP_ADMIN_USERNAME", "admin")
os.environ.setdefault("BOOTSTRAP_ADMIN_EMAIL", "admin@example.com")
os.environ.setdefault("BOOTSTRAP_ADMIN_PASSWORD", "AdminPass1!")


@pytest.fixture(scope="session", autouse=True)
def migrated_db():
    url = make_url(TEST_URL)
    admin_dsn = url.set(database="postgres", drivername="postgresql").render_as_string(
        hide_password=False
    )

    async def recreate():
        conn = await asyncpg.connect(admin_dsn)
        try:
            await conn.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = $1 AND pid <> pg_backend_pid()",
                url.database,
            )
            await conn.execute(f'DROP DATABASE IF EXISTS "{url.database}"')
            await conn.execute(f'CREATE DATABASE "{url.database}"')
        finally:
            await conn.close()

    import asyncio

    asyncio.run(recreate())
    env = {**os.environ, "DATABASE_URL": TEST_URL}
    for ini in ("alembic-account.ini", "alembic.ini"):
        subprocess.run(
            [sys.executable, "-m", "alembic", "-c", ini, "upgrade", "head"],
            cwd=API_DIR,
            env=env,
            check=True,
            capture_output=True,
            text=True,
        )
    # Second run must be a no-op (idempotent entrypoint).
    for ini in ("alembic-account.ini", "alembic.ini"):
        subprocess.run(
            [sys.executable, "-m", "alembic", "-c", ini, "upgrade", "head"],
            cwd=API_DIR,
            env=env,
            check=True,
            capture_output=True,
            text=True,
        )


@pytest_asyncio.fixture(scope="session")
async def client(migrated_db):
    from app.cli import bootstrap_admin
    from app.main import app

    await bootstrap_admin()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


@pytest.fixture(scope="session")
def mail_codes():
    """Capture account-kit email codes instead of sending SMTP mail."""
    from account_kit.config import get_config

    codes: dict[tuple[str, str], str] = {}

    async def capture(to_email: str, purpose: str, code: str, language: str) -> None:
        codes[(to_email, purpose)] = code

    get_config().mailer = capture
    return codes


async def login(client: AsyncClient, username: str, password: str) -> str:
    res = await client.post(
        "/api/v1/auth/login", data={"username": username, "password": password}
    )
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}
