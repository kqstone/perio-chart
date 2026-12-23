# PyInstaller onedir build for the standalone Windows server.
# Build from the repo root after building the frontends:
#   pnpm --filter @kqstone/perio-chart-website run build
#   VITE_BASE=/app/ pnpm --filter @kqstone/perio-chart-web run build
#   pyinstaller apps/windows-server/perio-server.spec
# Output: dist/PerioChartServer/ (PerioChartServer.exe + _internal/)
import os
from pathlib import Path

from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_submodules,
    copy_metadata,
)

SPEC_DIR = Path(SPECPATH).resolve()
REPO = SPEC_DIR.parents[1]
API_DIR = REPO / "apps" / "api"

web_dist = Path(os.environ.get("PERIO_WEB_DIST_SRC", REPO / "apps" / "web" / "dist"))
website_dist = Path(
    os.environ.get("PERIO_WEBSITE_DIST_SRC", REPO / "apps" / "website" / "dist")
)
for dist, label in ((web_dist, "workbench"), (website_dist, "website")):
    if not (dist / "index.html").is_file():
        raise SystemExit(
            f"{label} dist not found at {dist}; build the frontends first "
            "(see apps/windows-server/README.md)"
        )

datas = [
    (str(web_dist), "web_dist"),
    (str(website_dist), "website_dist"),
    (str(SPEC_DIR / "example.env"), "."),
]
# account-kit email templates + upgrade SQL + i18n data.
datas += collect_data_files("account_kit")

hiddenimports = []
hiddenimports += collect_submodules("uvicorn")
hiddenimports += collect_submodules("account_kit")
hiddenimports += collect_submodules("app")
hiddenimports += [
    "aiosqlite",
    "sqlalchemy.dialects.sqlite.aiosqlite",
    "greenlet",
    "email_validator",
    "PIL",
    "anyio._backends._asyncio",
]

for pkg in ("account-kit", "fastapi", "pydantic", "sqlalchemy", "uvicorn"):
    try:
        datas += copy_metadata(pkg)
    except Exception:
        pass

a = Analysis(
    [str(SPEC_DIR / "perio_server_entry.py")],
    pathex=[str(API_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    runtime_hooks=[],
    # Standalone is SQLite-only; the PostgreSQL driver and test stack
    # stay out of the bundle.
    excludes=["pytest", "asyncpg", "psycopg", "psycopg2", "tkinter"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="PerioChartServer",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,  # WinSW captures stdout/stderr; no window as a service
    disable_windowed_traceback=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="PerioChartServer",
)
