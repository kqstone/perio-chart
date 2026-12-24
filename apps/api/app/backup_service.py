"""Unified database backup / restore service.

One implementation backs every entry point: the admin console
(manual run, upload, verify, download, delete, restore), the
in-process auto-backup scheduler, the legacy desktop backup alias
and the standalone CLI (``backup-db --source upgrade|manual``).

A backup is the database file alone (SQLite ``.db`` via the online
backup API, PostgreSQL custom-format ``.dump`` via pg_dump) plus a
``<filename>.meta.json`` sidecar with source / sha256 / schema
version. ``.env`` and other secrets are never included; restoring
onto a new machine means recreating the secret configuration there.

Retention: manual and uploaded backups are never auto-cleaned;
auto backups keep ``retain`` copies (default 14, floor 3);
upgrade and pre-restore safety backups each keep 5.

Manual, auto, CLI and restore operations are mutually exclusive:
an in-process lock plus an OS file lock in the settings directory,
so a CLI backup cannot race the running service either.

Configuration persists as JSON: desktop
``<data_dir>/backup-settings.json``, web
``<PERIO_BACKUP_DIR>/backup-settings.json``. Switching the backup
directory keeps the previous directories in ``knownDirectories``;
their backups stay listed read-only (``protected``) so an admin can
still verify / download / restore them, but not delete them here.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import uuid
from contextlib import contextmanager
from datetime import date, datetime, time as dtime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Optional
from urllib.parse import quote

from app.config import settings
from app.sqlite_init import SQLITE_SCHEMA_VERSION

logger = logging.getLogger(__name__)

SOURCES = ("manual", "auto", "upgrade", "pre-restore", "upload")
PROTECTED_SOURCES = ("upgrade", "pre-restore")
AUTO_RETAIN_DEFAULT = 14
AUTO_RETAIN_FLOOR = 3
SAFETY_RETAIN = 5  # upgrade / pre-restore, each
DEFAULT_TIME = "02:30"
_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\.(db|dump)$")
_SOURCE_IN_NAME_RE = re.compile(
    r"-(manual|auto|upgrade|pre-restore|upload)(?:-[0-9a-f]{6})?\.(?:db|dump)$"
)
_REQUIRED_SQLITE_TABLES = {"users", "patients", "charts", "app_settings"}

_thread_lock = threading.Lock()
_settings_lock = threading.RLock()


class BackupError(Exception):
    """User-facing backup failure with an HTTP status."""

    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


class BackupBusyError(BackupError):
    def __init__(self, detail: str = "已有备份或恢复任务正在进行，请稍后再试"):
        super().__init__(detail, status_code=409)


# --- mode / paths -----------------------------------------------------------


def mode() -> str:
    return "desktop" if settings.PERIO_STANDALONE else "web"


def db_type() -> str:
    return "sqlite" if settings.is_sqlite else "postgresql"


def _data_dir() -> Optional[Path]:
    return Path(settings.PERIO_DATA_DIR) if settings.PERIO_DATA_DIR else None


def default_directory() -> Path:
    if settings.PERIO_STANDALONE:
        data = _data_dir()
        if data is not None:
            return data / "backups"
    return Path(settings.PERIO_BACKUP_DIR or "/app/backups")


def settings_path() -> Path:
    """Where backup-settings.json lives (never inside a switched dir)."""
    if settings.PERIO_STANDALONE:
        data = _data_dir()
        if data is not None:
            return data / "backup-settings.json"
    return Path(settings.PERIO_BACKUP_DIR or "/app/backups") / "backup-settings.json"


def allowed_directories() -> list[Path]:
    """Web whitelist from PERIO_BACKUP_ALLOWED_DIRS (comma/pathsep list).

    The default directory is always allowed so a fresh deployment can
    save settings without extra configuration. Desktop mode has no
    whitelist (loopback + validation instead) and returns [].
    """
    if settings.PERIO_STANDALONE:
        return []
    raw = settings.PERIO_BACKUP_ALLOWED_DIRS or ""
    parts = re.split(r"[,\n;]+", raw) if os.name != "nt" else re.split(r"[,\n]+", raw)
    if os.pathsep not in (",", ";"):
        parts = [p for chunk in parts for p in chunk.split(os.pathsep)]
    result: list[Path] = []
    for part in parts:
        part = part.strip()
        if part:
            resolved = Path(part).expanduser().resolve()
            if resolved not in result:
                result.append(resolved)
    default = default_directory().resolve()
    if default not in result:
        result.insert(0, default)
    return result


def sqlite_db_path() -> Optional[Path]:
    url = settings.DATABASE_URL or ""
    if not url.startswith("sqlite"):
        return None
    raw = url.split(":///", 1)[-1] if ":///" in url else ""
    if not raw or raw == ":memory:":
        return None
    return Path(raw)


# --- configuration ----------------------------------------------------------


def _default_config() -> dict[str, Any]:
    directory = default_directory()
    return {
        "enabled": bool(settings.PERIO_STANDALONE),  # desktop on, web off
        "time": DEFAULT_TIME,
        "retain": AUTO_RETAIN_DEFAULT,
        "directory": str(directory),
        "lastSuccessAt": None,
        "lastError": None,
        # Internal scheduler bookkeeping (not part of the API contract).
        "lastAutoAt": None,
        "lastAutoSlot": None,
        "lastAutoAttemptAt": None,
        "lastAutoAttemptSlot": None,
        "knownDirectories": [str(directory)],
    }


def load_config() -> dict[str, Any]:
    config = _default_config()
    path = settings_path()
    try:
        stored = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return config
    except (OSError, ValueError):
        logger.exception("could not read %s; using backup defaults", path)
        return config
    if isinstance(stored, dict):
        for key in config:
            if key in stored and stored[key] is not None:
                config[key] = stored[key]
    # Sanitize values that drive scheduling / cleanup.
    config["enabled"] = bool(config["enabled"])
    if not _TIME_RE.match(str(config["time"])):
        config["time"] = DEFAULT_TIME
    try:
        config["retain"] = min(365, max(AUTO_RETAIN_FLOOR, int(config["retain"])))
    except (TypeError, ValueError):
        config["retain"] = AUTO_RETAIN_DEFAULT
    if not str(config["directory"]).strip():
        config["directory"] = str(default_directory())
    known = config.get("knownDirectories")
    if not isinstance(known, list):
        known = []
    known = [str(k) for k in known if str(k).strip()]
    if config["directory"] not in known:
        known.append(config["directory"])
    config["knownDirectories"] = known
    return config


def _save_config(config: dict[str, Any]) -> None:
    path = settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    tmp.write_text(
        json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    os.replace(tmp, path)


def _update_config_fields(**fields: Any) -> dict[str, Any]:
    with _settings_lock:
        config = load_config()
        config.update(fields)
        _save_config(config)
        return config


def public_config(config: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    config = config or load_config()
    return {
        "enabled": bool(config["enabled"]),
        "time": config["time"],
        "retain": int(config["retain"]),
        "directory": config["directory"],
        "defaultDirectory": str(default_directory()),
        "allowedDirectories": [str(p) for p in allowed_directories()],
        "mode": mode(),
        "dbType": db_type(),
        "lastSuccessAt": config.get("lastSuccessAt"),
        "lastError": config.get("lastError"),
    }


def _is_system_install_dir(path: Path) -> bool:
    resolved = path.resolve()
    if resolved.parent == resolved:  # filesystem root
        return True
    parts = [p.lower() for p in resolved.parts]
    if os.name == "nt":
        if len(parts) >= 2 and parts[1] in (
            "windows",
            "program files",
            "program files (x86)",
        ):
            return True
    else:
        if len(parts) >= 2 and parts[1] in (
            "usr", "bin", "sbin", "etc", "boot", "proc", "sys", "dev", "system",
        ):
            return True
    # Frozen desktop build: never write backups into the install tree.
    if getattr(sys, "frozen", False):
        install = Path(sys.executable).resolve().parent
        if resolved == install or install in resolved.parents:
            return True
    return False


def _validate_writable_directory(path: Path) -> Path:
    resolved = path.expanduser().resolve()
    try:
        resolved.mkdir(parents=True, exist_ok=True)
        probe = resolved / f".perio-backup-write-test-{uuid.uuid4().hex[:8]}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
    except OSError as exc:
        raise BackupError(f"备份目录不可写：{resolved}（{exc.strerror or exc}）") from exc
    return resolved


def update_config(
    *,
    enabled: bool,
    time: str,
    retain: int,
    directory: str,
    is_loopback: bool,
) -> dict[str, Any]:
    if not _TIME_RE.match(time or ""):
        raise BackupError("自动备份时间格式应为 HH:MM（24 小时制）")
    if not (AUTO_RETAIN_FLOOR <= int(retain) <= 365):
        raise BackupError(
            f"自动备份保留份数应在 {AUTO_RETAIN_FLOOR}–365 之间（保底 {AUTO_RETAIN_FLOOR} 份）"
        )
    if not (directory or "").strip():
        raise BackupError("备份目录不能为空")
    with _settings_lock:
        config = load_config()
        current = Path(config["directory"]).expanduser().resolve()
        target = Path(directory).expanduser().resolve()
        if settings.PERIO_STANDALONE:
            if target != current and not is_loopback:
                raise BackupError(
                    "桌面版修改备份目录仅限服务器本机（回环）操作", status_code=403
                )
            if _is_system_install_dir(target):
                raise BackupError("不能把备份目录设在系统或程序安装目录下")
            target = _validate_writable_directory(target)
        else:
            allowed = allowed_directories()
            if target not in allowed:
                raise BackupError(
                    "Web 版备份目录只能选择部署时配置的白名单目录"
                    "（PERIO_BACKUP_ALLOWED_DIRS）"
                )
            target = _validate_writable_directory(target)
        known = list(config["knownDirectories"])
        for entry in (str(current), str(target)):
            if entry not in known:
                known.append(entry)
        config.update(
            enabled=bool(enabled),
            time=time,
            retain=int(retain),
            directory=str(target),
            knownDirectories=known,
        )
        _save_config(config)
        logger.info(
            "backup config updated: enabled=%s time=%s retain=%s directory=%s",
            enabled, time, retain, target,
        )
        return public_config(config)


# --- mutual exclusion -------------------------------------------------------


@contextmanager
def exclusive() -> Iterator[None]:
    """Non-blocking lock shared by manual/auto/CLI/restore operations."""
    if not _thread_lock.acquire(blocking=False):
        raise BackupBusyError()
    handle = None
    try:
        lock_path = settings_path().parent / ".backup.lock"
        try:
            lock_path.parent.mkdir(parents=True, exist_ok=True)
            handle = open(lock_path, "a+b")
            if os.name == "nt":
                import msvcrt

                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if handle is not None:
                handle.close()
            raise BackupBusyError() from exc
        yield
    finally:
        if handle is not None:
            try:
                if os.name == "nt":
                    import msvcrt

                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            handle.close()
        _thread_lock.release()


# --- file metadata ----------------------------------------------------------


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _meta_path(path: Path) -> Path:
    return path.with_name(path.name + ".meta.json")


def _read_meta(path: Path) -> Optional[dict[str, Any]]:
    try:
        meta = json.loads(_meta_path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


def _write_meta(path: Path, meta: dict[str, Any]) -> None:
    target = _meta_path(path)
    tmp = target.with_name(f".{target.name}.{uuid.uuid4().hex[:8]}.tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, target)


def _infer_source(filename: str) -> str:
    match = _SOURCE_IN_NAME_RE.search(filename)
    # Legacy backups (perio-backup-YYYYMMDD-HHMMSS.db, no meta) carry no
    # source; classify as manual so retention cleanup never touches them.
    return match.group(1) if match else "manual"


def _sqlite_info(path: Path, *, full: bool = False) -> dict[str, Any]:
    info: dict[str, Any] = {
        "integrity": "failed",
        "schemaVersion": None,
        "compatible": False,
        "tables": set(),
    }
    try:
        with open(path, "rb") as fh:
            if fh.read(16) != b"SQLite format 3\x00":
                return info
        uri = f"file:{quote(path.resolve().as_posix())}?mode=ro"
        conn = sqlite3.connect(uri, uri=True)
        try:
            check = "integrity_check" if full else "quick_check"
            row = conn.execute(f"PRAGMA {check}").fetchone()
            info["integrity"] = "ok" if row and row[0] == "ok" else "failed"
            tables = {
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            info["tables"] = tables
            if "perio_schema_version" in tables:
                row = conn.execute(
                    "SELECT version FROM perio_schema_version WHERE id = 1"
                ).fetchone()
                if row is not None:
                    info["schemaVersion"] = int(row[0])
        finally:
            conn.close()
    except (OSError, sqlite3.Error):
        return info
    version = info["schemaVersion"]
    info["compatible"] = (
        info["integrity"] == "ok"
        and _REQUIRED_SQLITE_TABLES.issubset(info["tables"])
        and (version is None or 1 <= version <= SQLITE_SCHEMA_VERSION)
    )
    return info


def _dump_magic_ok(path: Path) -> bool:
    try:
        with open(path, "rb") as fh:
            return fh.read(5) == b"PGDMP"
    except OSError:
        return False


def _pg_tool(name: str) -> str:
    tool = shutil.which(name)
    if not tool:
        raise BackupError(
            f"服务器未安装 {name}，无法执行 PostgreSQL 备份/恢复；"
            "请在部署镜像中安装 postgresql-client 后重试",
            status_code=500,
        )
    return tool


def _pg_params() -> dict[str, Any]:
    from sqlalchemy.engine import make_url

    url = make_url(settings.DATABASE_URL or "")
    return {
        "host": url.host or "127.0.0.1",
        "port": str(url.port or 5432),
        "user": url.username or "",
        "password": url.password or "",
        "database": url.database or "",
    }


def _pg_env() -> dict[str, str]:
    env = dict(os.environ)
    password = _pg_params()["password"]
    if password:
        env["PGPASSWORD"] = password
    env.setdefault("PGCONNECT_TIMEOUT", "10")
    return env


def _run_pg_tool(argv: list[str], action: str) -> None:
    proc = subprocess.run(
        argv, capture_output=True, text=True, env=_pg_env(), check=False
    )
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip()[-500:]
        raise BackupError(f"{action} 失败：{tail or '未知错误'}", status_code=500)


def _pg_schema_version() -> Optional[str]:
    """Alembic stamps for the meta sidecar; best-effort, never fatal."""
    try:
        asyncio.get_running_loop()
        return None  # sync caller in a thread / CLI has no running loop
    except RuntimeError:
        pass

    async def query() -> Optional[str]:
        import asyncpg

        params = _pg_params()
        conn = await asyncpg.connect(
            host=params["host"], port=int(params["port"]),
            user=params["user"], password=params["password"] or None,
            database=params["database"], timeout=10,
        )
        try:
            stamps = []
            for table in ("perio_alembic_version", "account_alembic_version"):
                value = None
                for schema in ("public", "auth"):
                    try:
                        value = await conn.fetchval(
                            f'SELECT version_num FROM "{schema}"."{table}" LIMIT 1'
                        )
                    except Exception:
                        value = None
                    if value:
                        break
                stamps.append(str(value) if value else "?")
            return "/".join(stamps)
        finally:
            await conn.close()

    try:
        return asyncio.run(query())
    except Exception:
        logger.warning("could not read PostgreSQL schema version for backup meta")
        return None


def build_item(path: Path, current_directory: Path) -> dict[str, Any]:
    stat = path.stat()
    meta = _read_meta(path)
    meta_fresh = bool(meta) and meta.get("sizeBytes") == stat.st_size
    ext = path.suffix.lower()
    file_db_type = "sqlite" if ext == ".db" else "postgresql"
    source = (meta or {}).get("source") or _infer_source(path.name)
    if source not in SOURCES:
        source = "manual"
    if meta_fresh:
        integrity = meta.get("integrity") or "unknown"
        schema_version = meta.get("schemaVersion")
        sha = meta.get("sha256") or _sha256(path)
        compatible = bool(meta.get("compatible", integrity == "ok"))
        if (meta.get("dbType") or file_db_type) != db_type():
            compatible = False
    elif ext == ".db":
        info = _sqlite_info(path)
        integrity = info["integrity"]
        schema_version = info["schemaVersion"]
        sha = _sha256(path)
        compatible = bool(info["compatible"]) and db_type() == "sqlite"
    else:
        integrity = "ok" if _dump_magic_ok(path) else "failed"
        schema_version = (meta or {}).get("schemaVersion")
        sha = _sha256(path)
        compatible = integrity == "ok" and db_type() == "postgresql"
    created = (meta or {}).get("createdAt") or datetime.fromtimestamp(
        stat.st_mtime, tz=timezone.utc
    ).isoformat()
    protected = (
        source in PROTECTED_SOURCES
        or path.parent.resolve() != current_directory.resolve()
    )
    return {
        "filename": path.name,
        "directory": str(path.parent),
        "createdAt": created,
        "source": source,
        "sizeBytes": stat.st_size,
        "sha256": sha,
        "schemaVersion": schema_version,
        "integrity": integrity,
        "compatible": compatible,
        "protected": protected,
    }


def _scan_directory(directory: Path, current_directory: Path) -> list[dict[str, Any]]:
    if not directory.is_dir():
        return []
    live = sqlite_db_path()
    items = []
    for path in directory.iterdir():
        if not path.is_file() or path.suffix.lower() not in (".db", ".dump"):
            continue
        if live is not None and path.resolve() == live.resolve():
            continue  # never list the live database as a backup
        try:
            items.append(build_item(path, current_directory))
        except OSError:
            logger.warning("could not stat backup file %s", path)
    return items


def list_backups() -> dict[str, Any]:
    config = load_config()
    current = Path(config["directory"])
    directories: list[Path] = []
    for entry in [config["directory"], *config["knownDirectories"]]:
        path = Path(entry)
        if path.resolve() not in [d.resolve() for d in directories]:
            directories.append(path)
    items: list[dict[str, Any]] = []
    for directory in directories:
        items.extend(_scan_directory(directory, current))
    items.sort(key=lambda i: (i["createdAt"], i["filename"]), reverse=True)
    return {"config": public_config(config), "items": items}


def validate_filename(filename: str) -> str:
    name = Path(filename or "").name
    if name != filename or not _FILENAME_RE.match(name):
        raise BackupError("备份文件名不合法")
    return name


def resolve_backup(filename: str) -> Path:
    """Find a backup by name: current directory first, then previous ones."""
    name = validate_filename(filename)
    config = load_config()
    live = sqlite_db_path()
    for entry in [config["directory"], *config["knownDirectories"]]:
        candidate = Path(entry) / name
        if candidate.is_file():
            if live is not None and candidate.resolve() == live.resolve():
                break
            return candidate
    raise BackupError("备份不存在", status_code=404)


# --- creation ---------------------------------------------------------------


def _cleanup_locked(source: str, retain: int) -> list[str]:
    """Delete oldest backups of one source in the current directory."""
    config = load_config()
    current = Path(config["directory"])
    items = [
        i for i in _scan_directory(current, current) if i["source"] == source
    ]
    items.sort(key=lambda i: (i["createdAt"], i["filename"]), reverse=True)
    removed = []
    for item in items[max(retain, 0):]:
        path = current / item["filename"]
        try:
            path.unlink()
            _meta_path(path).unlink(missing_ok=True)
            removed.append(item["filename"])
        except OSError:
            logger.exception("could not remove expired backup %s", path)
    if removed:
        logger.info("backup retention (%s, keep %s) removed %s", source, retain, removed)
    return removed


def _record_auto_attempt(slot: str) -> None:
    _update_config_fields(
        lastAutoAttemptAt=datetime.now(timezone.utc).isoformat(),
        lastAutoAttemptSlot=slot,
    )


def _create_locked(source: str, output: Optional[Path] = None) -> dict[str, Any]:
    if source not in SOURCES:
        raise BackupError(f"未知备份来源：{source}")
    config = load_config()
    current = Path(config["directory"])
    if output is not None:
        dest = Path(output).expanduser()
        if not dest.is_absolute():
            dest = (Path.cwd() / dest).resolve()
        directory = dest.parent
    else:
        directory = current
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        ext = ".db" if settings.is_sqlite else ".dump"
        dest = directory / f"perio-backup-{stamp}-{source}-{uuid.uuid4().hex[:6]}{ext}"
    live = sqlite_db_path()
    if live is not None and dest.resolve() == live.resolve():
        raise BackupError("备份目标不能是正在使用的数据库文件")
    directory.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        raise BackupError(f"备份文件已存在：{dest.name}", status_code=409)
    tmp = directory / f".backup-{uuid.uuid4().hex}.tmp"
    slot = _slot_for(datetime.now(), config["time"]).isoformat()
    if source == "auto":
        _record_auto_attempt(slot)
    try:
        if settings.is_sqlite:
            if live is None or not live.is_file():
                raise BackupError("数据库文件不存在，无法备份", status_code=500)
            src = sqlite3.connect(
                f"file:{quote(live.resolve().as_posix())}?mode=ro", uri=True
            )
            try:
                dst = sqlite3.connect(tmp)
                try:
                    src.backup(dst)
                finally:
                    dst.close()
            finally:
                src.close()
            info = _sqlite_info(tmp, full=True)
            if info["integrity"] != "ok":
                raise BackupError("备份完整性校验失败", status_code=500)
            schema_version: Any = info["schemaVersion"]
            compatible = bool(info["compatible"])
        else:
            pg_dump = _pg_tool("pg_dump")
            params = _pg_params()
            _run_pg_tool(
                [
                    pg_dump, "--format=custom", "--no-owner", "--no-privileges",
                    "-h", params["host"], "-p", params["port"],
                    "-U", params["user"], "-d", params["database"],
                    "-f", str(tmp),
                ],
                "pg_dump 备份",
            )
            if not _dump_magic_ok(tmp):
                raise BackupError("pg_dump 产物校验失败", status_code=500)
            schema_version = _pg_schema_version()
            compatible = True
        os.replace(tmp, dest)
        now = datetime.now(timezone.utc)
        meta = {
            "filename": dest.name,
            "createdAt": now.isoformat(),
            "source": source,
            "dbType": db_type(),
            "sizeBytes": dest.stat().st_size,
            "sha256": _sha256(dest),
            "schemaVersion": schema_version,
            "integrity": "ok",
            "compatible": compatible,
        }
        try:
            _write_meta(dest, meta)
        except OSError as exc:
            dest.unlink(missing_ok=True)
            raise BackupError(f"写入备份元数据失败：{exc}", status_code=500) from exc
    except BackupError as exc:
        tmp.unlink(missing_ok=True)
        if source == "auto":
            _update_config_fields(lastError=exc.detail)
        raise
    except Exception as exc:  # noqa: BLE001 - surfaced as a clear API error
        tmp.unlink(missing_ok=True)
        logger.exception("backup (%s) failed", source)
        if source == "auto":
            _update_config_fields(lastError=str(exc))
        raise BackupError(f"备份失败：{exc}", status_code=500) from exc

    fields: dict[str, Any] = {"lastSuccessAt": now.isoformat()}
    if source == "auto":
        fields.update(lastAutoAt=now.isoformat(), lastAutoSlot=slot, lastError=None)
    _update_config_fields(**fields)
    logger.info("backup created: %s (source=%s)", dest.name, source)
    # Retention only for backups landing in the configured directory;
    # an explicit CLI --output elsewhere is the caller's to manage.
    if dest.parent.resolve() == current.resolve():
        if source == "auto":
            _cleanup_locked("auto", max(AUTO_RETAIN_FLOOR, int(config["retain"])))
        elif source in PROTECTED_SOURCES:
            _cleanup_locked(source, SAFETY_RETAIN)
    return build_item(dest, current)


def create_backup(
    source: str = "manual", output: Optional[Path] = None
) -> dict[str, Any]:
    with exclusive():
        return _create_locked(source, output)


# --- verify / delete / upload ----------------------------------------------


def verify_backup(filename: str) -> dict[str, Any]:
    path = resolve_backup(filename)
    config = load_config()
    item = build_item(path, Path(config["directory"]))
    meta = _read_meta(path)
    error: Optional[str] = None
    if path.suffix.lower() == ".db":
        info = _sqlite_info(path, full=True)
        item["integrity"] = info["integrity"]
        item["schemaVersion"] = info["schemaVersion"]
        item["compatible"] = bool(info["compatible"]) and db_type() == "sqlite"
    else:
        if not _dump_magic_ok(path):
            item["integrity"] = "failed"
            item["compatible"] = False
        else:
            try:
                pg_restore = _pg_tool("pg_restore")
                _run_pg_tool([pg_restore, "--list", str(path)], "pg_restore 校验")
                item["integrity"] = "ok"
                item["compatible"] = db_type() == "postgresql"
            except BackupError as exc:
                item["integrity"] = "unknown"
                item["compatible"] = False
                error = exc.detail
    item["sha256"] = _sha256(path)
    if meta and meta.get("sha256") and meta["sha256"] != item["sha256"]:
        item["integrity"] = "failed"
        item["compatible"] = False
        error = "文件校验和与元数据不一致，备份可能已损坏或被篡改"
    item["ok"] = item["integrity"] == "ok" and bool(item["compatible"])
    if error:
        item["error"] = error
    return item


def delete_backup(filename: str) -> dict[str, Any]:
    with exclusive():
        path = resolve_backup(filename)
        config = load_config()
        item = build_item(path, Path(config["directory"]))
        if item["protected"]:
            reason = (
                "旧目录中的备份为只读展示，不能在此删除"
                if path.parent.resolve() != Path(config["directory"]).resolve()
                else "升级前/恢复前安全备份不能手动删除（自动保留最近 5 份）"
            )
            raise BackupError(reason, status_code=403)
        path.unlink()
        _meta_path(path).unlink(missing_ok=True)
        logger.info("backup deleted: %s", path.name)
        return item


def finalize_upload(
    tmp_path: Path, filename: str, meta_bytes: Optional[bytes] = None
) -> dict[str, Any]:
    """Validate an uploaded backup temp file and move it into place."""
    name = validate_filename(filename)
    expected_ext = ".db" if settings.is_sqlite else ".dump"
    if Path(name).suffix.lower() != expected_ext:
        raise BackupError(
            f"备份类型与当前数据库不匹配：当前为 {db_type()}，应上传 {expected_ext} 文件"
        )
    with exclusive():
        config = load_config()
        directory = Path(config["directory"])
        directory.mkdir(parents=True, exist_ok=True)
        dest = directory / name
        live = sqlite_db_path()
        if live is not None and dest.resolve() == live.resolve():
            raise BackupError("不能覆盖正在使用的数据库文件")
        if dest.exists():
            raise BackupError(f"同名备份已存在：{name}", status_code=409)
        if tmp_path.stat().st_size == 0:
            raise BackupError("上传文件为空")
        if expected_ext == ".db":
            info = _sqlite_info(tmp_path, full=True)
            if info["integrity"] != "ok":
                raise BackupError("上传文件不是完整的 SQLite 数据库备份")
            if not info["compatible"]:
                raise BackupError(
                    "上传备份与当前版本不兼容（缺少必要数据表或 schema 版本过新）"
                )
            schema_version: Any = info["schemaVersion"]
        else:
            if not _dump_magic_ok(tmp_path):
                raise BackupError("上传文件不是 PostgreSQL custom-format 备份（.dump）")
            pg_restore = _pg_tool("pg_restore")
            _run_pg_tool([pg_restore, "--list", str(tmp_path)], "pg_restore 校验")
            schema_version = None
        sha = _sha256(tmp_path)
        uploaded_meta: Optional[dict[str, Any]] = None
        if meta_bytes:
            try:
                uploaded_meta = json.loads(meta_bytes.decode("utf-8"))
            except (ValueError, UnicodeDecodeError) as exc:
                raise BackupError("上传的 meta.json 不是合法 JSON") from exc
            if not isinstance(uploaded_meta, dict):
                raise BackupError("上传的 meta.json 格式不合法")
            if uploaded_meta.get("sha256") and uploaded_meta["sha256"] != sha:
                raise BackupError("上传文件校验和与 meta.json 不一致")
            if uploaded_meta.get("dbType") and uploaded_meta["dbType"] != db_type():
                raise BackupError("meta.json 显示备份来自不同类型的数据库")
            schema_version = uploaded_meta.get("schemaVersion", schema_version)
        os.replace(tmp_path, dest)
        now = datetime.now(timezone.utc)
        meta = {
            "filename": dest.name,
            "createdAt": (uploaded_meta or {}).get("createdAt") or now.isoformat(),
            "source": "upload",
            "dbType": db_type(),
            "sizeBytes": dest.stat().st_size,
            "sha256": sha,
            "schemaVersion": schema_version,
            "integrity": "ok",
            "compatible": True,
        }
        _write_meta(dest, meta)
        logger.info("backup uploaded: %s", dest.name)
        return build_item(dest, directory)


# --- auto-backup scheduling -------------------------------------------------


def _slot_for(now: datetime, time_str: str) -> date:
    """Most recent scheduled date at or before ``now`` (local time)."""
    hour, minute = (int(p) for p in time_str.split(":"))
    if now.time() >= dtime(hour, minute):
        return now.date()
    return now.date() - timedelta(days=1)


def is_auto_due(config: dict[str, Any], now: Optional[datetime] = None) -> bool:
    """Due when the latest scheduled slot has no successful auto backup.

    Covers the missed-run case: service off at 02:30, started later
    that day or days after — the slot is still unfulfilled, so the
    backup runs at startup instead of waiting for tomorrow. A failed
    attempt for the same slot retries after an hour, not every tick.
    """
    if not config.get("enabled"):
        return False
    now = now or datetime.now()
    slot = _slot_for(now, config.get("time") or DEFAULT_TIME).isoformat()
    last_slot = config.get("lastAutoSlot")
    if last_slot and str(last_slot) >= slot:
        return False
    if config.get("lastAutoAttemptSlot") == slot and config.get("lastError"):
        attempt_at = config.get("lastAutoAttemptAt")
        try:
            attempted = datetime.fromisoformat(str(attempt_at))
            if attempted.tzinfo is not None:
                attempted = attempted.astimezone().replace(tzinfo=None)
            if now - attempted < timedelta(hours=1):
                return False
        except (TypeError, ValueError):
            pass
    return True


def run_auto_if_due(now: Optional[datetime] = None) -> Optional[dict[str, Any]]:
    config = load_config()
    if not config["enabled"]:
        return None
    if not config.get("lastAutoSlot") and not settings_path().is_file():
        # First ever start with the desktop default: baseline the
        # current slot instead of treating install day as "missed".
        # Once settings exist (user saved / enabled), a missing slot
        # is a genuine missed run and catches up immediately.
        slot = _slot_for(now or datetime.now(), config["time"]).isoformat()
        _update_config_fields(lastAutoSlot=slot)
        return None
    if not is_auto_due(config, now):
        return None
    try:
        return create_backup("auto")
    except BackupBusyError:
        logger.info("auto backup deferred: another backup/restore is running")
        return None


async def scheduler_loop(interval_seconds: float = 30.0) -> None:
    """In-process scheduler, started from the FastAPI lifespan."""
    while True:
        try:
            await asyncio.to_thread(run_auto_if_due)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - scheduler must never kill the app
            logger.exception("auto backup check failed")
        await asyncio.sleep(interval_seconds)


# --- restore ----------------------------------------------------------------


def _prepare_sqlite_candidate(source: Path) -> tuple[Path, list[str], int]:
    """Copy + integrity + migration rehearsal + session invalidation.

    Runs in a worker thread. The returned file is ready to atomically
    replace the live database; the original backup is untouched.
    """
    info = _sqlite_info(source, full=True)
    if info["integrity"] != "ok":
        raise BackupError("备份完整性校验失败，不能恢复")
    if not _REQUIRED_SQLITE_TABLES.issubset(info["tables"]):
        raise BackupError("备份缺少必要数据表，不能恢复")
    version = info["schemaVersion"]
    if version is not None and version > SQLITE_SCHEMA_VERSION:
        raise BackupError(
            f"备份 schema 版本 {version} 高于当前程序支持的 "
            f"{SQLITE_SCHEMA_VERSION}，请先升级程序再恢复"
        )
    candidate = source.parent / f".restore-candidate-{uuid.uuid4().hex}.db"
    shutil.copyfile(source, candidate)
    try:
        # Migration rehearsal on the copy: older backups are upgraded
        # here, so a migration failure aborts before anything live
        # is touched, and the installed file is already current.
        async def migrate() -> None:
            from sqlalchemy.ext.asyncio import create_async_engine

            from app.sqlite_init import init_sqlite_db

            engine = create_async_engine(
                f"sqlite+aiosqlite:///{candidate.resolve().as_posix()}"
            ).execution_options(schema_translate_map={"auth": None})
            try:
                await init_sqlite_db(engine)
            finally:
                await engine.dispose()

        asyncio.run(migrate())
        info = _sqlite_info(candidate, full=True)
        if info["integrity"] != "ok" or not info["compatible"]:
            raise BackupError("备份迁移预演后校验失败，已中止恢复")

        from app.admin_auth import revocation_threshold

        threshold = revocation_threshold()
        now = datetime.now(timezone.utc)
        # SQLite datetime columns store naive-UTC strings (see db_compat).
        now_text = now.strftime("%Y-%m-%d %H:%M:%S.%f")
        conn = sqlite3.connect(candidate)
        try:
            tables = {
                r[0]
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            # SQLite stores UUIDs as 32-char hex; normalize to the
            # dashed form used in JWT sub / revocation keys.
            user_ids = []
            for r in conn.execute("SELECT id FROM users"):
                try:
                    user_ids.append(str(uuid.UUID(str(r[0]))))
                except (ValueError, TypeError):
                    user_ids.append(str(r[0]))
            # All sessions die with the restore: access-token exp
            # thresholds, refresh tokens, sync devices, session ids.
            conn.execute("UPDATE users SET current_session_id = NULL")
            if "refresh_tokens" in tables:
                conn.execute(
                    "UPDATE refresh_tokens SET revoked_at = ?, "
                    "revoked_reason = 'backup_restore' WHERE revoked_at IS NULL",
                    (now_text,),
                )
            if "sync_devices" in tables:
                conn.execute(
                    "UPDATE sync_devices SET revoked_at = ?, "
                    "revoked_reason = 'backup_restore' WHERE revoked_at IS NULL",
                    (now_text,),
                )
            for user_id in user_ids:
                conn.execute(
                    "INSERT INTO app_settings (key, value, updated_at) "
                    "VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET "
                    "value = excluded.value, updated_at = excluded.updated_at",
                    (
                        f"revoked_exp_before:{user_id}",
                        json.dumps(threshold),
                        now_text,
                    ),
                )
            conn.commit()
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.execute("PRAGMA journal_mode = DELETE")
        finally:
            conn.close()
        for suffix in ("-wal", "-shm"):
            Path(str(candidate) + suffix).unlink(missing_ok=True)
        return candidate, user_ids, threshold
    except BaseException:
        candidate.unlink(missing_ok=True)
        for suffix in ("-wal", "-shm"):
            Path(str(candidate) + suffix).unlink(missing_ok=True)
        raise


def _install_sqlite_candidate(candidate: Path, live: Path) -> None:
    """Atomically replace the live db, rolling back on any failure.

    Caller must have disposed the SQLAlchemy engine first so no
    pooled connection holds the file (matters on Windows).
    """
    live.parent.mkdir(parents=True, exist_ok=True)
    rollback = live.parent / f".restore-rollback-{uuid.uuid4().hex}.db"
    install_tmp = live.parent / f".restore-install-{uuid.uuid4().hex}.tmp"
    had_live = live.is_file()
    try:
        if had_live:
            # Flush any WAL left behind before copying the rollback.
            try:
                conn = sqlite3.connect(live)
                try:
                    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                finally:
                    conn.close()
            except sqlite3.Error:
                logger.warning("could not checkpoint live db before restore")
            shutil.copyfile(live, rollback)
        shutil.copyfile(candidate, install_tmp)
        with open(install_tmp, "rb+") as fh:
            os.fsync(fh.fileno())
        for suffix in ("-wal", "-shm"):
            Path(str(live) + suffix).unlink(missing_ok=True)
        last_exc: Optional[OSError] = None
        for _ in range(10):  # a straggler connection may hold the file briefly
            try:
                os.replace(install_tmp, live)
                last_exc = None
                break
            except OSError as exc:
                last_exc = exc
                threading.Event().wait(0.5)
        if last_exc is not None:
            raise last_exc
        info = _sqlite_info(live, full=True)
        if info["integrity"] != "ok" or not info["compatible"]:
            raise BackupError("恢复后校验失败，已回滚到恢复前数据库", status_code=500)
        # Candidate was checkpointed to DELETE mode for a clean copy;
        # the live database runs WAL (persistent in the file header).
        conn = sqlite3.connect(live)
        try:
            conn.execute("PRAGMA journal_mode = WAL")
        finally:
            conn.close()
    except BaseException:
        install_tmp.unlink(missing_ok=True)
        if had_live and rollback.is_file():
            for suffix in ("-wal", "-shm"):
                Path(str(live) + suffix).unlink(missing_ok=True)
            try:
                os.replace(rollback, live)
            except OSError:
                logger.exception(
                    "restore rollback failed; pre-restore backup is in the backup directory"
                )
                raise
        raise
    finally:
        rollback.unlink(missing_ok=True)


async def _invalidate_sessions_pg() -> tuple[list[str], int]:
    from sqlalchemy import select, update

    from account_kit.models import RefreshToken, User
    from app.admin_auth import revocation_threshold
    from app.db import async_session_maker
    from app.models import AppSetting, SyncDevice

    threshold = revocation_threshold()
    now = datetime.now(timezone.utc)
    async with async_session_maker() as db:
        user_ids = [str(uid) for uid in (await db.scalars(select(User.id))).all()]
        await db.execute(update(User).values(current_session_id=None))
        await db.execute(
            update(RefreshToken)
            .where(RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now, revoked_reason="backup_restore")
        )
        await db.execute(
            update(SyncDevice)
            .where(SyncDevice.revoked_at.is_(None))
            .values(revoked_at=now, revoked_reason="backup_restore")
        )
        for user_id in user_ids:
            key = f"revoked_exp_before:{user_id}"
            row = await db.get(AppSetting, key)
            if row is None:
                db.add(AppSetting(key=key, value=threshold, updated_at=now))
            else:
                row.value = threshold
                row.updated_at = now
        await db.commit()
    return user_ids, threshold


async def restore_backup(filename: str) -> dict[str, Any]:
    """Restore a backup. Password/confirm checks happen in the router.

    A pre-restore safety backup is taken first; SQLite candidates go
    through integrity + migration rehearsal on a copy, then the
    engine is disposed and the file atomically replaced (rollback
    copy kept until post-restore verification passes). PostgreSQL
    uses pg_restore --single-transaction, so a failure leaves the
    database untouched. All sessions are invalidated either way.
    """
    from app.admin_auth import note_revoked
    from app.db import engine

    with exclusive():
        path = resolve_backup(filename)
        expected_ext = ".db" if settings.is_sqlite else ".dump"
        if path.suffix.lower() != expected_ext:
            raise BackupError(
                f"备份类型与当前数据库不匹配：当前为 {db_type()}，不能恢复 {path.suffix} 文件"
            )
        verified = await asyncio.to_thread(verify_backup, filename)
        if not verified["ok"]:
            raise BackupError(
                verified.get("error")
                or "备份校验未通过（完整性或兼容性），不能恢复"
            )
        pre_restore = await asyncio.to_thread(_create_locked, "pre-restore")
        logger.info(
            "restore started: %s (pre-restore backup %s)",
            path.name, pre_restore["filename"],
        )
        if settings.is_sqlite:
            live = sqlite_db_path()
            if live is None:
                raise BackupError("当前数据库不是文件型 SQLite，无法恢复", status_code=500)
            candidate, user_ids, threshold = await asyncio.to_thread(
                _prepare_sqlite_candidate, path
            )
            try:
                await engine.dispose()
                await asyncio.to_thread(_install_sqlite_candidate, candidate, live)
            finally:
                candidate.unlink(missing_ok=True)
        else:
            pg_restore = _pg_tool("pg_restore")
            params = _pg_params()
            await engine.dispose()
            await asyncio.to_thread(
                _run_pg_tool,
                [
                    pg_restore, "--single-transaction", "--clean", "--if-exists",
                    "--no-owner", "--no-privileges",
                    "-h", params["host"], "-p", params["port"],
                    "-U", params["user"], "-d", params["database"],
                    str(path),
                ],
                "pg_restore 恢复",
            )
            user_ids, threshold = await _invalidate_sessions_pg()
        for user_id in user_ids:
            try:
                note_revoked(uuid.UUID(user_id), threshold)
            except (ValueError, TypeError):
                continue
        logger.info("restore completed: %s; all sessions invalidated", path.name)
        return {
            "ok": True,
            "filename": path.name,
            "preRestoreBackup": pre_restore["filename"],
            "sessionsRevoked": True,
        }
