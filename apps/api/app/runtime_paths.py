"""Filesystem layout for the standalone (single-machine) install.

Program files are read-only (C:\\Program Files\\PerioChart); everything
writable lives in the data directory (C:\\ProgramData\\PerioChart):

    <data>/.env            configuration (generated from example.env)
    <data>/perio.db        SQLite database (+ -wal/-shm)
    <data>/logs/           service logs
    <data>/backups/        pre-upgrade / manual db backups
    <data>/downloads/      installer packages served at /api/downloads
    <data>/setup.token     one-time first-run token (deleted after setup)
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def bundle_dir() -> Path:
    """Directory holding bundled read-only resources.

    PyInstaller onedir: sys._MEIPASS (the _internal folder). Source
    checkout: the monorepo root, so apps/*/dist and
    apps/windows-server/example.env resolve the same way.
    """
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        return Path(meipass)
    # apps/api/app/runtime_paths.py -> repo root is three levels up.
    return Path(__file__).resolve().parents[3]


def program_dir() -> Path:
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return bundle_dir()


def default_data_dir() -> Path:
    env = os.environ.get("PERIO_DATA_DIR", "").strip()
    if env:
        return Path(env).expanduser()
    if sys.platform.startswith("win"):
        program_data = os.environ.get("PROGRAMDATA", r"C:\ProgramData")
        return Path(program_data) / "PerioChart"
    return Path.home() / ".local" / "share" / "perio-chart"


def find_example_env() -> Path | None:
    """Locate the shipped example.env (first match wins)."""
    candidates: list[Path] = []
    env = os.environ.get("PERIO_EXAMPLE_ENV", "").strip()
    if env:
        candidates.append(Path(env).expanduser())
    # Source checkout: bundle_dir()/program_dir() are the repo root,
    # whose example.env is the Docker one -- the standalone example
    # must win. In the frozen bundle this path does not exist and the
    # bundled example.env (the standalone one, see perio-server.spec)
    # or the staged copy next to the service is used.
    candidates.append(bundle_dir() / "apps" / "windows-server" / "example.env")
    candidates.append(program_dir() / "example.env")
    candidates.append(bundle_dir() / "example.env")
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def find_dist(env_value: str, bundle_name: str, repo_rel: str) -> Path | None:
    """Locate a built frontend directory (website / workbench)."""
    candidates: list[Path] = []
    if env_value.strip():
        candidates.append(Path(env_value).expanduser())
    candidates.append(bundle_dir() / bundle_name)
    candidates.append(program_dir() / bundle_name)
    candidates.append(bundle_dir() / repo_rel)
    for candidate in candidates:
        if (candidate / "index.html").is_file():
            return candidate
    return None
