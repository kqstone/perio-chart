"""Standalone single-machine entry point (Windows service / local run).

Usage:
    python -m app.standalone [--data-dir DIR] [--host H] [--port P]
    python -m app.standalone backup-db [--data-dir DIR] [--output FILE]
                                       [--source upgrade|manual]
    python -m app.standalone reset-admin [--data-dir DIR]
    python -m app.standalone --init-only [--data-dir DIR]

Startup order matters: the data directory and its .env are resolved
(and generated on first run) before app.config / app.db are imported,
because settings and the engine are module-level singletons. The
Docker deployment never uses this module; it keeps uvicorn
app.main:app with PostgreSQL.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import logging.handlers
import os
import secrets
import shutil
import sys
from pathlib import Path

from app.env_file import parse_env_file, update_env_file
from app.runtime_paths import default_data_dir, find_dist, find_example_env

logger = logging.getLogger("perio.standalone")

_PLACEHOLDER_SECRETS = {
    "",
    "dev-only-change-me",
    "change-me-jwt-secret",
    "change-me-secret-key",
    "change-me-secret",
}

_MINIMAL_ENV = """# PerioChart 单机版配置（首次启动自动生成，改完重启服务生效）
PERIO_HOST=0.0.0.0
PERIO_PORT=8080
PERIO_ALLOW_REGISTER=true
PERIO_REQUIRE_APPROVAL=false
PERIO_REQUIRE_EMAIL_CODE=false
JWT_SECRET=change-me-jwt-secret
SECRET_KEY=change-me-secret-key
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM_EMAIL=
SMTP_TLS=true
PUBLIC_BASE_URL=
SSO_ENABLED=false
"""


def _ensure_env_file(data_dir: Path) -> Path:
    """Create <data>/.env from the shipped example.env on first run.

    Placeholder secrets are replaced with fresh random values; an
    existing .env is never touched (upgrades keep configuration).
    """
    env_path = data_dir / ".env"
    if env_path.is_file():
        return env_path
    example = find_example_env()
    if example is not None:
        shutil.copyfile(example, env_path)
        logger.info("created %s from %s", env_path, example)
    else:
        env_path.write_text(_MINIMAL_ENV, encoding="utf-8")
        logger.warning("example.env not found; wrote minimal %s", env_path)
    values = parse_env_file(env_path)
    updates: dict[str, str] = {}
    for key in ("JWT_SECRET", "SECRET_KEY"):
        if values.get(key, "") in _PLACEHOLDER_SECRETS:
            updates[key] = secrets.token_urlsafe(48)
    if updates:
        update_env_file(env_path, updates)
        logger.info("generated random secrets in %s", env_path)
    return env_path


def _prepare_environment(data_dir: Path) -> Path:
    """Resolve data dir + .env and seed process env before app imports."""
    for sub in ("", "logs", "backups", "downloads"):
        (data_dir / sub).mkdir(parents=True, exist_ok=True)
    env_path = _ensure_env_file(data_dir)
    values = parse_env_file(env_path)
    os.environ.setdefault("PERIO_STANDALONE", "1")
    os.environ.setdefault("PERIO_DATA_DIR", str(data_dir))
    os.environ["PERIO_ENV_FILE"] = str(env_path)
    if not os.environ.get("DATABASE_URL") and not values.get("DATABASE_URL"):
        db_path = (data_dir / "perio.db").resolve()
        # sqlite URL with an absolute path; as_posix keeps Windows
        # drive letters working (sqlite+aiosqlite:///C:/...).
        os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{db_path.as_posix()}"
    if not os.environ.get("DOWNLOAD_PATH") and not values.get("DOWNLOAD_PATH"):
        os.environ["DOWNLOAD_PATH"] = str(data_dir / "downloads")
    return env_path


def _setup_logging(data_dir: Path) -> None:
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    console = logging.StreamHandler(sys.stdout)
    console.setFormatter(fmt)
    root.addHandler(console)
    try:
        file_handler = logging.handlers.RotatingFileHandler(
            data_dir / "logs" / "perio-server.log",
            maxBytes=5 * 1024 * 1024,
            backupCount=5,
            encoding="utf-8",
        )
        file_handler.setFormatter(fmt)
        root.addHandler(file_handler)
    except OSError:
        logger.exception("could not open log file under %s", data_dir / "logs")


def _sqlite_db_path(data_dir: Path) -> Path:
    url = os.environ.get("DATABASE_URL") or parse_env_file(data_dir / ".env").get(
        "DATABASE_URL", ""
    )
    if url.startswith("sqlite"):
        raw = url.split(":///", 1)[-1] if ":///" in url else ""
        if raw and raw != ":memory:":
            return Path(raw)
    return data_dir / "perio.db"


def backup_db(
    data_dir: Path, output: str | None, source: str = "manual"
) -> Path:
    """Consistent online backup via app.backup_service.

    Safe while the service is running (WAL included) and mutually
    exclusive with manual/auto backups and restores in the service.
    The installer calls this with --source upgrade before replacing
    program files (upgrade backups keep the newest 5); a plain CLI
    run is a manual backup and is never auto-cleaned. Only the
    database plus its .meta.json sidecar are written, never .env.
    """
    _prepare_environment(data_dir)
    src_path = _sqlite_db_path(data_dir)
    if not src_path.is_file():
        raise SystemExit(f"database not found: {src_path}")
    from app.backup_service import BackupError, create_backup

    try:
        item = create_backup(
            source, output=Path(output).expanduser() if output else None
        )
    except BackupError as exc:
        raise SystemExit(exc.detail) from exc
    dest = Path(item["directory"]) / item["filename"]
    print(dest)
    return dest


async def _init_database() -> bool:
    """Init/upgrade schema, seed defaults, report initialized state."""
    from account_kit import seed_defaults

    from app.config import settings
    from app.db import async_session_maker, engine
    from app.setup_wizard import read_initialized

    if settings.is_sqlite:
        from app.sqlite_init import init_sqlite_db

        await init_sqlite_db(engine)
    async with async_session_maker() as db:
        await seed_defaults(db)
        from app.settings_store import load_persisted_runtime_settings

        await load_persisted_runtime_settings(db)
    return await read_initialized()


def _build_app(data_dir: Path, initialized: bool, host: str, port: int):
    from app.config import settings
    from app.main import app
    from app.setup_wizard import SetupState, UninitializedGate, build_setup_router
    from app.static_host import mount_static

    state = SetupState(data_dir, initialized=initialized, listen_host=host, listen_port=port)
    if not initialized:
        state.issue_token()
        logger.warning(
            "first run: open http://127.0.0.1:%s/setup on this machine "
            "(token in %s) to create the admin account",
            port,
            state.token_path,
        )
    app.include_router(build_setup_router(state))
    web_dist = find_dist(settings.PERIO_WEB_DIST, "web_dist", "apps/web/dist")
    website_dist = find_dist(
        settings.PERIO_WEBSITE_DIST, "website_dist", "apps/website/dist"
    )
    mount_static(app, web_dist=web_dist, website_dist=website_dist)
    app.add_middleware(UninitializedGate, state=state)
    app.state.setup = state
    return app


def _resolve_listen(data_dir: Path, host: str, port: int) -> tuple[str, int]:
    """Fall back to the previous endpoint if a pending port change
    landed on an occupied port, instead of crash-looping the service.
    """
    import json
    import socket

    marker = data_dir / "admin-pending-listen.json"
    if not marker.is_file():
        return host, port
    try:
        pending = json.loads(marker.read_text(encoding="utf-8"))
    except Exception:
        marker.unlink(missing_ok=True)
        return host, port
    if int(pending.get("newPort") or port) != port:
        return host, port
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind((host, port))
        available = True
    except OSError:
        available = False
    finally:
        sock.close()
    if available:
        marker.unlink(missing_ok=True)
        return host, port
    old_host = str(pending.get("oldHost") or "0.0.0.0")
    old_port = int(pending.get("oldPort") or 8080)
    logger.error(
        "new listen %s:%s is occupied; falling back to %s:%s",
        host, port, old_host, old_port,
    )
    try:
        update_env_file(
            data_dir / ".env",
            {"PERIO_HOST": old_host, "PERIO_PORT": str(old_port)},
        )
    except OSError:
        logger.exception("could not revert listen config in .env")
    marker.unlink(missing_ok=True)
    from app.config import settings

    settings.PERIO_HOST = old_host
    settings.PERIO_PORT = old_port
    return old_host, old_port


def serve(data_dir: Path, host_override: str | None, port_override: int | None,
          init_only: bool = False) -> int:
    _prepare_environment(data_dir)
    _setup_logging(data_dir)
    from app.config import settings

    if settings.JWT_SECRET in _PLACEHOLDER_SECRETS:
        logger.error(
            "JWT_SECRET in %s is missing or a placeholder; refusing to start. "
            "Set a random value or delete .env to regenerate on next start "
            "(only before first setup).",
            data_dir / ".env",
        )
        return 2
    host = host_override or settings.PERIO_HOST
    port = port_override or settings.PERIO_PORT
    if host_override is None and port_override is None:
        host, port = _resolve_listen(data_dir, host, port)
    initialized = asyncio.run(_init_database())
    if init_only:
        logger.info("init-only complete (initialized=%s)", initialized)
        return 0
    app = _build_app(data_dir, initialized, host, port)
    import uvicorn

    logger.info(
        "PerioChart standalone listening on http://%s:%s (data dir %s, initialized=%s)",
        host,
        port,
        data_dir,
        initialized,
    )
    # Single worker: SQLite + in-memory account-kit state assume one
    # process. WinSW restarts the process on failure.
    uvicorn.run(app, host=host, port=port, workers=1, log_level="info")
    return 0


def reset_admin(data_dir: Path) -> int:
    """Emergency local admin password reset (console access required)."""
    import getpass

    _prepare_environment(data_dir)
    _setup_logging(data_dir)
    asyncio.run(_init_database())

    async def _reset() -> int:
        from sqlalchemy import select

        from account_kit import AdminSetupError, ensure_admin
        from account_kit.models import User
        from app.db import async_session_maker

        async with async_session_maker() as db:
            admin = (
                await db.execute(select(User).where(User.is_admin.is_(True)))
            ).scalars().first()
            if admin is None:
                print("no admin exists yet; complete the /setup wizard first")
                return 1
            username, email = admin.username, admin.email
        password = getpass.getpass(f"new password for admin {username}: ")
        if password != getpass.getpass("repeat new password: "):
            print("passwords do not match")
            return 1
        async with async_session_maker() as db:
            try:
                await ensure_admin(db, username, email, password, reset_password=True)
            except AdminSetupError as exc:
                print(f"reset failed: {exc}")
                return 1
        print(f"admin password reset for {username}")
        return 0

    return asyncio.run(_reset())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="perio-server")
    parser.add_argument("--data-dir", default="", help="writable data directory")
    parser.add_argument("--host", default=None, help="override PERIO_HOST")
    parser.add_argument("--port", type=int, default=None, help="override PERIO_PORT")
    parser.add_argument(
        "--init-only", action="store_true", help="create .env/db/schema and exit"
    )
    sub = parser.add_subparsers(dest="command")
    backup = sub.add_parser("backup-db", help="online-backup the SQLite database")
    backup.add_argument("--output", default=None)
    backup.add_argument(
        "--source",
        choices=("upgrade", "manual"),
        default="manual",
        help="upgrade: pre-upgrade safety backup (keeps newest 5); "
        "manual: never auto-cleaned (default)",
    )
    backup.add_argument("--data-dir", default="", dest="data_dir_sub")
    reset = sub.add_parser("reset-admin", help="reset the admin password (local console)")
    reset.add_argument("--data-dir", default="", dest="data_dir_sub")
    args = parser.parse_args(argv)

    chosen = getattr(args, "data_dir_sub", "") or args.data_dir
    data_dir = Path(chosen).expanduser() if chosen else default_data_dir()
    if args.command == "backup-db":
        backup_db(data_dir, args.output, source=args.source)
        return 0
    if args.command == "reset-admin":
        return reset_admin(data_dir)
    return serve(data_dir, args.host, args.port, init_only=args.init_only)


if __name__ == "__main__":
    raise SystemExit(main())
