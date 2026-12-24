"""PerioChart manager: tray GUI shell around the /admin/ console.

Independent of the WinSW service: closing/exiting the manager never
stops the server. Loads /setup (first run, with token) or /admin/
(loopback exchange-code session, no password prompt) in WebView2;
falls back to the default browser when WebView2 is unavailable.
Close button minimizes to tray. The console can ask this manager
(via request files in the data dir) to restart the service or open
the data folder, neither of which the service process can do
visibly from session 0.
"""
import json
import os
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

SERVICE = "PerioChartService"
DATA_DIR = Path(os.environ.get("ProgramData", r"C:\ProgramData")) / "PerioChart"


def read_port() -> int:
    try:
        for line in (DATA_DIR / ".env").read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("PERIO_PORT="):
                return int(line.split("=", 1)[1].strip())
    except Exception:
        pass
    return 8080


def base_url() -> str:
    return f"http://127.0.0.1:{read_port()}"


def start_url() -> str:
    token_file = DATA_DIR / "setup.token"
    try:
        token = token_file.read_text(encoding="utf-8").strip()
    except Exception:
        token = ""
    if token:
        return f"{base_url()}/setup?token={token}"
    return f"{base_url()}/admin/"


def service_running() -> bool:
    try:
        with urllib.request.urlopen(base_url() + "/api/health", timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


def autostart_enabled() -> bool:
    if sys.platform != "win32":
        return False
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Run",
        ) as key:
            winreg.QueryValueEx(key, "PerioChartManager")
        return True
    except OSError:
        return False


def set_autostart(enabled: bool) -> None:
    if sys.platform != "win32":
        return
    import winreg

    with winreg.OpenKey(
        winreg.HKEY_CURRENT_USER,
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        0,
        winreg.KEY_SET_VALUE,
    ) as key:
        if enabled:
            exe = sys.executable
            winreg.SetValueEx(
                key, "PerioChartManager", 0, winreg.REG_SZ,
                f'"{exe}" --minimized',
            )
        else:
            try:
                winreg.DeleteValue(key, "PerioChartManager")
            except OSError:
                pass


def sc(action: str) -> None:
    # Service control needs elevation; runas prompts UAC.
    import ctypes

    ctypes.windll.shell32.ShellExecuteW(
        None, "runas", "sc.exe", f"{action} {SERVICE}", None, 0
    )


def make_icon():
    from PIL import Image, ImageDraw

    img = Image.new("RGBA", (64, 64), (13, 148, 136, 255))
    d = ImageDraw.Draw(img)
    d.rectangle([14, 14, 50, 50], outline=(255, 255, 255, 255), width=4)
    d.line([20, 42, 32, 26, 44, 36], fill=(255, 255, 255, 255), width=4)
    return img


def main() -> int:
    minimized = "--minimized" in sys.argv

    # Single instance per user; second launch just exits (tray icon
    # of the first instance remains the entry point).
    mutex = None
    if sys.platform == "win32":
        import ctypes

        mutex = ctypes.windll.kernel32.CreateMutexW(
            None, False, "Local\\PerioChartManager"
        )
        if ctypes.windll.kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
            return 0

    try:
        import webview
    except Exception:
        webview = None

    if webview is None:
        webbrowser.open(start_url())
        return 0

    window = webview.create_window(
        "PerioChart 管理",
        start_url(),
        width=1200,
        height=820,
        hidden=minimized,
    )
    state = {"quitting": False}

    def show(icon=None, item=None):
        # Reload so a changed port / expired session re-exchanges
        # silently instead of showing a stale page.
        try:
            window.load_url(start_url())
        except Exception:
            pass
        window.show()
        window.restore()

    def choose_backup_dir():
        path = ""
        try:
            result = window.create_file_dialog(webview.FOLDER_DIALOG)
            if result:
                path = str(result[0])
        except Exception:
            try:
                import tkinter as tk
                from tkinter import filedialog

                root = tk.Tk()
                root.withdraw()
                root.attributes("-topmost", True)
                path = filedialog.askdirectory(title="选择 PerioChart 备份文件夹") or ""
                root.destroy()
            except Exception:
                path = ""
        try:
            (DATA_DIR / "backup-dir-choice.json").write_text(
                json.dumps({"path": path}), encoding="utf-8"
            )
        except OSError:
            pass

    def request_poll_thread():
        while not state["quitting"]:
            for action in ("restart-service", "open-data-dir", "choose-backup-dir"):
                req = DATA_DIR / f"admin-request-{action}.txt"
                try:
                    fresh = time.time() - req.stat().st_mtime < 600
                except OSError:
                    continue
                try:
                    req.unlink()
                except OSError:
                    pass
                if not fresh:
                    continue
                if action == "choose-backup-dir":
                    choose_backup_dir()
                elif action == "restart-service":
                    sc("stop")
                    time.sleep(2)
                    sc("start")
                    time.sleep(3)
                    show()
                else:
                    try:
                        os.startfile(DATA_DIR)
                    except Exception:
                        pass
            time.sleep(2)

    def quit_app(icon=None, item=None):
        state["quitting"] = True
        if icon is not None:
            icon.stop()
        window.destroy()

    def on_closing():
        if state["quitting"]:
            return True
        window.hide()
        return False

    window.events.closing += on_closing

    def tray_thread():
        try:
            import pystray

            def status_text(item):
                return "服务：运行中" if service_running() else "服务：未运行"

            menu = pystray.Menu(
                pystray.MenuItem("打开管理界面", show, default=True),
                pystray.MenuItem(
                    "在浏览器中打开",
                    lambda icon, item: webbrowser.open(start_url()),
                ),
                pystray.Menu.SEPARATOR,
                pystray.MenuItem(status_text, None, enabled=False),
                pystray.MenuItem(
                    "启动服务", lambda icon, item: sc("start")
                ),
                pystray.MenuItem(
                    "停止服务", lambda icon, item: sc("stop")
                ),
                pystray.MenuItem(
                    "重启服务",
                    lambda icon, item: (sc("stop"), sc("start")),
                ),
                pystray.MenuItem(
                    "打开数据目录",
                    lambda icon, item: os.startfile(DATA_DIR),
                ),
                pystray.MenuItem(
                    "开机自启",
                    lambda icon, item: set_autostart(not autostart_enabled()),
                    checked=lambda item: autostart_enabled(),
                ),
                pystray.Menu.SEPARATOR,
                pystray.MenuItem("退出管理器（不停止服务）", quit_app),
            )
            icon = pystray.Icon(
                "PerioChart", make_icon(), "PerioChart 管理", menu
            )
            icon.run()
        except Exception:
            pass

    threading.Thread(target=tray_thread, daemon=True).start()
    threading.Thread(target=request_poll_thread, daemon=True).start()
    # WebView2 user data must be user-writable, not Program Files.
    storage = Path(
        os.environ.get("LOCALAPPDATA", str(Path.home()))
    ) / "PerioChart" / "manager-webview"
    storage.mkdir(parents=True, exist_ok=True)
    try:
        webview.start(storage_path=str(storage))
    except Exception:
        # WebView2 runtime missing: degrade to default browser.
        webbrowser.open(start_url())
    return 0


if __name__ == "__main__":
    sys.exit(main())
