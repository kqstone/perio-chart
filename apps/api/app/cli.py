"""Ops CLI: wait-db / bootstrap-admin (idempotent, env-driven)."""

from __future__ import annotations

import argparse
import asyncio
import logging
import sys

from sqlalchemy import select, text

from account_kit import AdminSetupError, ensure_admin, seed_defaults
from account_kit.models import User
from app.config import settings
from app.db import async_session_maker, engine

logger = logging.getLogger(__name__)


async def wait_db(timeout_seconds: int = 60) -> None:
    for attempt in range(timeout_seconds):
        try:
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
            return
        except Exception:
            if attempt == timeout_seconds - 1:
                raise
            await asyncio.sleep(1)


async def bootstrap_admin() -> None:
    username = settings.BOOTSTRAP_ADMIN_USERNAME.strip()
    email = settings.BOOTSTRAP_ADMIN_EMAIL.strip()
    password = settings.BOOTSTRAP_ADMIN_PASSWORD
    async with async_session_maker() as db:
        await seed_defaults(db)
        existing = (
            await db.execute(select(User).where(User.is_admin.is_(True)))
        ).scalars().first()
        if existing is not None:
            logger.info("admin already exists (%s), skipping bootstrap", existing.username)
            return
        if not (username and email and password):
            logger.warning(
                "no admin exists and BOOTSTRAP_ADMIN_* is incomplete; "
                "set them and restart to create the first admin"
            )
            return
        try:
            admin = await ensure_admin(db, username, email, password)
        except AdminSetupError as exc:
            logger.error("bootstrap admin failed: %s", exc)
            raise SystemExit(1) from exc
        logger.info("created bootstrap admin %s", admin.username)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    parser.add_argument("command", choices=["wait-db", "bootstrap-admin"])
    args = parser.parse_args()
    if args.command == "wait-db":
        asyncio.run(wait_db())
    else:
        asyncio.run(bootstrap_admin())


if __name__ == "__main__":
    main()
    sys.exit(0)
