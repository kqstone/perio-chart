# PyInstaller onedir for the tray manager GUI (pywebview + pystray).
from pathlib import Path

SPEC_DIR = Path(SPECPATH).resolve()

a = Analysis(
    [str(SPEC_DIR / "manager.py")],
    pathex=[],
    binaries=[],
    datas=[],
    hiddenimports=["webview", "pystray", "PIL"],
    hookspath=[],
    runtime_hooks=[],
    excludes=["tkinter"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="PerioChartManager",
    debug=False,
    strip=False,
    upx=False,
    console=False,
)
coll = COLLECT(
    exe, a.binaries, a.datas, strip=False, upx=False, name="PerioChartManager"
)
