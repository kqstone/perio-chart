"""Admin backup/restore: service, endpoints, retention, scheduling.

Runs against the shared test database (TEST_DB_BACKEND=sqlite for
the standalone configuration). Backup directories are per-test tmp
dirs; the restore test replaces the live test DB with a backup taken
moments earlier, so it must stay after the other tests in this file.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from app import backup_service
from app.config import settings
from tests.conftest import auth, login

ADMIN_PW = "AdminPass1!"
API_DIR = Path(__file__).resolve().parents[1]


@pytest.fixture()
def backup_env(tmp_path, monkeypatch):
    """Web mode with a tmp backup dir + one extra whitelisted dir."""
    backups = tmp_path / "backups"
    allowed2 = tmp_path / "allowed2"
    monkeypatch.setattr(settings, "PERIO_STANDALONE", False)
    monkeypatch.setattr(settings, "PERIO_DATA_DIR", "")
    monkeypatch.setattr(settings, "PERIO_BACKUP_DIR", str(backups))
    monkeypatch.setattr(
        settings, "PERIO_BACKUP_ALLOWED_DIRS", f"{backups},{allowed2}"
    )
    return {"backups": backups, "allowed2": allowed2, "tmp": tmp_path}


@pytest.fixture()
def desktop_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    monkeypatch.setattr(settings, "PERIO_STANDALONE", True)
    monkeypatch.setattr(settings, "PERIO_DATA_DIR", str(data_dir))
    return {"data": data_dir, "tmp": tmp_path}


async def _admin(client):
    return auth(await login(client, "admin", ADMIN_PW))


async def _run_backup(client, headers):
    res = await client.post("/api/admin/backups/run", json={}, headers=headers)
    assert res.status_code == 200, res.text
    return res.json()


# --- config -----------------------------------------------------------------


async def test_web_defaults_and_config_whitelist(client, backup_env):
    admin = await _admin(client)
    res = await client.get("/api/admin/backups", headers=admin)
    assert res.status_code == 200, res.text
    config = res.json()["config"]
    assert config["mode"] == "web"
    assert config["dbType"] == backup_service.db_type()
    assert config["enabled"] is False  # web default off
    assert config["time"] == "02:30"
    assert config["retain"] == 14
    assert config["directory"] == str(backup_env["backups"])
    assert config["defaultDirectory"] == str(backup_env["backups"])
    assert str(backup_env["allowed2"]) in config["allowedDirectories"]
    assert config["lastSuccessAt"] is None
    assert res.json()["items"] == []

    # Directory outside the whitelist is refused.
    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": True, "time": "03:00", "retain": 7,
              "directory": str(backup_env["tmp"] / "elsewhere")},
        headers=admin,
    )
    assert res.status_code == 400, res.text
    # Retain below the floor of 3 is refused.
    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": True, "time": "03:00", "retain": 2,
              "directory": str(backup_env["backups"])},
        headers=admin,
    )
    assert res.status_code == 422, res.text
    # Bad time format is refused.
    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": True, "time": "25:00", "retain": 7,
              "directory": str(backup_env["backups"])},
        headers=admin,
    )
    assert res.status_code == 400, res.text

    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": True, "time": "03:00", "retain": 7,
              "directory": str(backup_env["allowed2"])},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    assert res.json()["config"]["directory"] == str(backup_env["allowed2"])
    # Persisted to PERIO_BACKUP_DIR/backup-settings.json.
    stored = json.loads(
        (backup_env["backups"] / "backup-settings.json").read_text()
    )
    assert stored["enabled"] is True and stored["retain"] == 7


async def test_desktop_defaults_and_directory_rules(client, desktop_env):
    admin = await _admin(client)
    res = await client.get("/api/admin/backups", headers=admin)
    config = res.json()["config"]
    assert config["mode"] == "desktop"
    assert config["enabled"] is True  # desktop default on
    assert config["time"] == "02:30"
    assert config["retain"] == 14
    assert config["directory"] == str(desktop_env["data"] / "backups")

    custom = desktop_env["tmp"] / "custom-backups"
    payload = {"enabled": True, "time": "02:30", "retain": 14,
               "directory": str(custom)}
    # Changing the directory from a non-loopback host is refused.
    res = await client.put(
        "/api/admin/backups/config", json=payload,
        headers={**admin, "Host": "192.168.1.10"},
    )
    assert res.status_code == 403, res.text
    # System/install directories are refused even from loopback.
    system_dir = (
        r"C:\Windows\perio-backups" if os.name == "nt" else "/usr/local/backups"
    )
    res = await client.put(
        "/api/admin/backups/config",
        json={**payload, "directory": system_dir},
        headers={**admin, "Host": "127.0.0.1"},
    )
    assert res.status_code == 400, res.text
    # Loopback + writable custom directory works and persists in data_dir.
    res = await client.put(
        "/api/admin/backups/config", json=payload,
        headers={**admin, "Host": "127.0.0.1"},
    )
    assert res.status_code == 200, res.text
    assert (desktop_env["data"] / "backup-settings.json").is_file()
    assert custom.is_dir()


async def test_choose_directory_flow(client, desktop_env):
    admin = await _admin(client)
    loopback = {**admin, "Host": "127.0.0.1"}
    res = await client.post(
        "/api/admin/backups/choose-directory", json={}, headers=loopback
    )
    assert res.status_code == 200, res.text
    assert (desktop_env["data"] / "admin-request-choose-backup-dir.txt").is_file()
    res = await client.get("/api/admin/backups/choose-directory", headers=loopback)
    assert res.json() == {"pending": True, "path": None}
    # Manager writes the choice; GET returns it.
    chosen = desktop_env["tmp"] / "picked"
    (desktop_env["data"] / "backup-dir-choice.json").write_text(
        json.dumps({"path": str(chosen)})
    )
    res = await client.get("/api/admin/backups/choose-directory", headers=loopback)
    assert res.json() == {"pending": False, "path": str(chosen)}
    # Non-loopback is refused.
    res = await client.post(
        "/api/admin/backups/choose-directory", json={},
        headers={**admin, "Host": "192.168.1.10"},
    )
    assert res.status_code == 403


# --- create / meta / list / verify / download / delete ----------------------


async def test_manual_backup_meta_and_list(client, backup_env):
    admin = await _admin(client)
    item = await _run_backup(client, admin)
    assert item["source"] == "manual"
    assert item["integrity"] == "ok"
    assert item["compatible"] is True
    assert item["protected"] is False
    if backup_service.db_type() == "sqlite":
        from app.sqlite_init import SQLITE_SCHEMA_VERSION
        assert item["schemaVersion"] == SQLITE_SCHEMA_VERSION
    else:
        assert item["schemaVersion"]  # alembic stamps, e.g. 0009_.../0001_...
    path = backup_env["backups"] / item["filename"]
    assert path.is_file()
    assert item["sizeBytes"] == path.stat().st_size
    assert item["sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
    # Meta sidecar exists and carries no secrets / .env content.
    meta = json.loads(Path(str(path) + ".meta.json").read_text())
    assert meta["source"] == "manual"
    assert meta["sha256"] == item["sha256"]
    assert meta["dbType"] == backup_service.db_type()
    assert not any("secret" in k.lower() or "password" in k.lower()
                   or "env" in k.lower() for k in meta)

    res = await client.get("/api/admin/backups", headers=admin)
    items = res.json()["items"]
    assert [i["filename"] for i in items] == [item["filename"]]
    assert res.json()["config"]["lastSuccessAt"] is not None

    res = await client.post(
        f"/api/admin/backups/{item['filename']}/verify", json={}, headers=admin
    )
    assert res.status_code == 200, res.text
    assert res.json()["ok"] is True
    assert res.json()["integrity"] == "ok"

    res = await client.get(
        f"/api/admin/backups/{item['filename']}/download", headers=admin
    )
    assert res.status_code == 200
    assert res.content == path.read_bytes()

    res = await client.delete(
        f"/api/admin/backups/{item['filename']}", headers=admin
    )
    assert res.status_code == 200, res.text
    assert not path.exists()
    assert not Path(str(path) + ".meta.json").exists()
    res = await client.delete(
        f"/api/admin/backups/{item['filename']}", headers=admin
    )
    assert res.status_code == 404


async def test_legacy_backup_without_meta_is_listed(client, backup_env):
    admin = await _admin(client)
    item = await _run_backup(client, admin)
    legacy = backup_env["backups"] / (
        "perio-backup-20200101-000000" + Path(item["filename"]).suffix
    )
    shutil.copyfile(backup_env["backups"] / item["filename"], legacy)
    res = await client.get("/api/admin/backups", headers=admin)
    by_name = {i["filename"]: i for i in res.json()["items"]}
    old = by_name[legacy.name]
    assert old["source"] == "manual"  # unknown legacy source, never cleaned
    assert old["integrity"] == "ok"
    assert old["compatible"] is True
    if backup_service.db_type() == "sqlite":
        from app.sqlite_init import SQLITE_SCHEMA_VERSION
        assert old["schemaVersion"] == SQLITE_SCHEMA_VERSION
    assert old["sha256"] == hashlib.sha256(legacy.read_bytes()).hexdigest()


async def test_old_directory_items_are_read_only(client, backup_env):
    admin = await _admin(client)
    item = await _run_backup(client, admin)
    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": False, "time": "02:30", "retain": 14,
              "directory": str(backup_env["allowed2"])},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    res = await client.get("/api/admin/backups", headers=admin)
    old = next(i for i in res.json()["items"]
               if i["filename"] == item["filename"])
    assert old["directory"] == str(backup_env["backups"])
    assert old["protected"] is True
    # Still downloadable/verifiable, but not deletable from here.
    res = await client.post(
        f"/api/admin/backups/{item['filename']}/verify", json={}, headers=admin
    )
    assert res.json()["ok"] is True
    res = await client.delete(
        f"/api/admin/backups/{item['filename']}", headers=admin
    )
    assert res.status_code == 403


async def test_unauthenticated_and_traversal_rejected(client, backup_env):
    res = await client.get("/api/admin/backups")
    assert res.status_code == 401
    admin = await _admin(client)
    res = await client.delete("/api/admin/backups/..%2Fsecret.db", headers=admin)
    assert res.status_code in (400, 404)


# --- upload -----------------------------------------------------------------


async def test_upload_validation(client, backup_env):
    admin = await _admin(client)
    item = await _run_backup(client, admin)
    content = (backup_env["backups"] / item["filename"]).read_bytes()

    ext = Path(item["filename"]).suffix  # .db (sqlite) / .dump (postgres)
    wrong_ext = ".dump" if ext == ".db" else ".db"
    # Garbage with the right extension rejected.
    res = await client.post(
        "/api/admin/backups/upload",
        files={"file": (f"junk{ext}", b"not a database", "application/octet-stream")},
        headers=admin,
    )
    assert res.status_code == 400, res.text
    # Wrong type for this deployment rejected.
    res = await client.post(
        "/api/admin/backups/upload",
        files={"file": (f"backup{wrong_ext}", content, "application/octet-stream")},
        headers=admin,
    )
    assert res.status_code == 400, res.text
    # Valid backup accepted as source=upload.
    res = await client.post(
        "/api/admin/backups/upload",
        files={"file": (f"uploaded{ext}", content, "application/octet-stream")},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    assert res.json()["source"] == "upload"
    assert res.json()["integrity"] == "ok"
    # Duplicate name refused, no silent overwrite.
    res = await client.post(
        "/api/admin/backups/upload",
        files={"file": (f"uploaded{ext}", content, "application/octet-stream")},
        headers=admin,
    )
    assert res.status_code == 409
    # Meta with a mismatched checksum rejected.
    bad_meta = json.dumps(
        {"sha256": "0" * 64, "dbType": backup_service.db_type()}
    ).encode()
    res = await client.post(
        "/api/admin/backups/upload",
        files={
            "file": (f"uploaded2{ext}", content, "application/octet-stream"),
            "meta": (f"uploaded2{ext}.meta.json", bad_meta, "application/json"),
        },
        headers=admin,
    )
    assert res.status_code == 400, res.text
    assert not (backup_env["backups"] / f"uploaded2{ext}").exists()


# --- retention + mutual exclusion -------------------------------------------


async def test_retention_rules(client, backup_env):
    admin = await _admin(client)
    manual = await _run_backup(client, admin)
    # Auto keeps retain (floor 3) and never touches manual.
    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": True, "time": "02:30", "retain": 3,
              "directory": str(backup_env["backups"])},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    for _ in range(4):
        backup_service.create_backup("auto")
    items = backup_service.list_backups()["items"]
    assert len([i for i in items if i["source"] == "auto"]) == 3
    assert any(i["filename"] == manual["filename"] for i in items)
    # Upgrade safety backups keep 5 and are protected from deletion.
    for _ in range(6):
        backup_service.create_backup("upgrade")
    items = backup_service.list_backups()["items"]
    upgrades = [i for i in items if i["source"] == "upgrade"]
    assert len(upgrades) == 5
    assert all(i["protected"] for i in upgrades)
    res = await client.delete(
        f"/api/admin/backups/{upgrades[0]['filename']}", headers=admin
    )
    assert res.status_code == 403


async def test_backup_operations_are_mutually_exclusive(client, backup_env):
    admin = await _admin(client)
    with backup_service.exclusive():
        res = await client.post("/api/admin/backups/run", json={}, headers=admin)
        assert res.status_code == 409, res.text
    # Lock released: backup works again.
    await _run_backup(client, admin)


def test_auto_due_logic():
    base = {"enabled": True, "time": "02:30", "lastAutoSlot": None,
            "lastAutoAttemptSlot": None, "lastAutoAttemptAt": None,
            "lastError": None}
    now = datetime(2026, 12, 24, 9, 0)
    # Missed today's 02:30 slot -> catch up now.
    assert backup_service.is_auto_due(
        {**base, "lastAutoSlot": "2026-12-23"}, now)
    # Already done today -> not due.
    assert not backup_service.is_auto_due(
        {**base, "lastAutoSlot": "2026-12-24"}, now)
    # Before today's slot, yesterday missed -> still catch up.
    early = datetime(2026, 12, 24, 1, 0)
    assert backup_service.is_auto_due(
        {**base, "lastAutoSlot": "2026-12-22"}, early)
    assert not backup_service.is_auto_due(
        {**base, "lastAutoSlot": "2026-12-23"}, early)
    # Disabled never due.
    assert not backup_service.is_auto_due(
        {**base, "enabled": False, "lastAutoSlot": "2026-12-20"}, now)
    # Failed attempt for this slot retries after an hour, not every tick.
    failed = {**base, "lastAutoSlot": "2026-12-23",
              "lastAutoAttemptSlot": "2026-12-24",
              "lastAutoAttemptAt": (now - timedelta(minutes=10)).isoformat(),
              "lastError": "disk full"}
    assert not backup_service.is_auto_due(failed, now)
    failed["lastAutoAttemptAt"] = (now - timedelta(hours=2)).isoformat()
    assert backup_service.is_auto_due(failed, now)


def test_desktop_first_start_baselines_auto_slot(desktop_env):
    # Desktop first start: baseline the current slot, no surprise backup.
    assert backup_service.run_auto_if_due() is None
    assert (desktop_env["data"] / "backup-settings.json").is_file()
    assert backup_service.list_backups()["items"] == []


async def test_auto_catchup_creates_backup(client, backup_env):
    admin = await _admin(client)
    res = await client.put(
        "/api/admin/backups/config",
        json={"enabled": True, "time": "02:30", "retain": 14,
              "directory": str(backup_env["backups"])},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    # Simulate a missed slot two days ago; the next scheduler tick
    # (here: a direct call) catches up immediately.
    stale = (datetime.now().date() - timedelta(days=2)).isoformat()
    backup_service._update_config_fields(lastAutoSlot=stale)
    item = backup_service.run_auto_if_due()
    assert item is not None and item["source"] == "auto"
    config = backup_service.load_config()
    assert config["lastError"] is None
    assert config["lastSuccessAt"] is not None


def test_pg_tool_missing_is_explicit(monkeypatch):
    monkeypatch.setattr(backup_service.shutil, "which", lambda name: None)
    with pytest.raises(backup_service.BackupError) as excinfo:
        backup_service._pg_tool("pg_dump")
    assert "pg_dump" in excinfo.value.detail
    assert "postgresql-client" in excinfo.value.detail


async def test_cli_backup_db_source_upgrade(backup_env, tmp_path):
    """CLI backup-db reuses the service and records --source upgrade."""
    data_dir = tmp_path / "cli-data"
    data_dir.mkdir(parents=True)
    # A minimal live SQLite db, as an installed standalone would have;
    # DATABASE_URL from a PostgreSQL CI job must not leak into the CLI.
    import sqlite3

    conn = sqlite3.connect(data_dir / "perio.db")
    conn.execute("CREATE TABLE t (id INTEGER)")
    conn.commit()
    conn.close()
    env = dict(os.environ)
    for key in ("PERIO_DATA_DIR", "PERIO_STANDALONE", "PERIO_ENV_FILE",
                "PERIO_BACKUP_DIR", "PERIO_BACKUP_ALLOWED_DIRS",
                "DATABASE_URL"):
        env.pop(key, None)
    proc = subprocess.run(
        [sys.executable, "-m", "app.standalone", "backup-db",
         "--data-dir", str(data_dir), "--source", "upgrade"],
        cwd=API_DIR, env=env, capture_output=True, text=True, timeout=120,
    )
    assert proc.returncode == 0, proc.stderr
    dest = Path(proc.stdout.strip().splitlines()[-1])
    assert dest.is_file()
    assert dest.parent == data_dir / "backups"
    meta = json.loads(Path(str(dest) + ".meta.json").read_text())
    assert meta["source"] == "upgrade"


# --- restore ----------------------------------------------------------------


async def test_restore_rejects_bad_confirm_and_password(client, backup_env):
    admin = await _admin(client)
    item = await _run_backup(client, admin)
    res = await client.post(
        "/api/admin/backups/restore",
        json={"filename": item["filename"], "password": ADMIN_PW,
              "confirmText": "yes"},
        headers=admin,
    )
    assert res.status_code == 400, res.text
    res = await client.post(
        "/api/admin/backups/restore",
        json={"filename": item["filename"], "password": "WrongPass1!",
              "confirmText": "恢复"},
        headers=admin,
    )
    assert res.status_code == 401, res.text
    # Corrupt candidate: refused before anything is replaced, and no
    # pre-restore backup is consumed on a candidate that cannot run.
    corrupt = backup_env["backups"] / "corrupt.db"
    corrupt.write_bytes(b"SQLite format 3\x00" + b"\x00" * 200)
    res = await client.post(
        "/api/admin/backups/restore",
        json={"filename": "corrupt.db", "password": ADMIN_PW,
              "confirmText": "恢复"},
        headers=admin,
    )
    assert res.status_code == 400, res.text
    items = backup_service.list_backups()["items"]
    assert not any(i["source"] == "pre-restore" for i in items)
    # Admin session still valid after refused restores.
    res = await client.get("/api/admin/backups", headers=admin)
    assert res.status_code == 200


async def test_restore_rolls_back_data_and_revokes_sessions(client, backup_env):
    from datetime import timezone

    from app.db import async_session_maker
    from app.models import AppSetting

    admin = await _admin(client)
    item = await _run_backup(client, admin)
    # Change data after the backup; restore must roll it back.
    async with async_session_maker() as db:
        db.add(AppSetting(key="restore-marker", value="after-backup",
                          updated_at=datetime.now(timezone.utc)))
        await db.commit()

    res = await client.post(
        "/api/admin/backups/restore",
        json={"filename": item["filename"], "password": ADMIN_PW,
              "confirmText": "恢复"},
        headers=admin,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["ok"] is True
    assert body["sessionsRevoked"] is True
    assert body["preRestoreBackup"]

    # Data rolled back, pre-restore safety backup listed + protected.
    async with async_session_maker() as db:
        assert await db.get(AppSetting, "restore-marker") is None
    items = backup_service.list_backups()["items"]
    pre = [i for i in items if i["source"] == "pre-restore"]
    assert len(pre) == 1 and pre[0]["protected"] is True
    assert pre[0]["filename"] == body["preRestoreBackup"]

    # The pre-restore admin token is revoked; a fresh login works
    # (next second: kit JWTs have exp but no iat, so revocation is
    # exp-threshold based with one-second granularity).
    res = await client.get("/api/admin/backups", headers=admin)
    assert res.status_code == 401, res.text
    import asyncio

    await asyncio.sleep(1.1)
    admin2 = await _admin(client)
    res = await client.get("/api/admin/backups", headers=admin2)
    assert res.status_code == 200, res.text
