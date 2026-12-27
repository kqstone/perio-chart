"""End-to-end smoke test for the standalone server (stdlib only).

Starts the server on a throwaway data directory, walks the first-run
setup wizard, registration/login, patient+chart creation, static
hosting and cache headers, then restarts and checks persistence plus
the backup-db subcommand.

Usage (source checkout):
    python apps/windows-server/smoke_test.py
Usage (built exe, e.g. CI):
    python apps/windows-server/smoke_test.py --exe dist/PerioChartServer/PerioChartServer.exe
"""

from __future__ import annotations

import argparse
import json
import re
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Client:
    def __init__(self, base: str):
        self.base = base
        self.opener = urllib.request.build_opener(_NoRedirect())

    def request(self, method, path, body=None, headers=None, form=False):
        data = None
        hdrs = dict(headers or {})
        if body is not None:
            if form:
                from urllib.parse import urlencode

                data = urlencode(body).encode()
                hdrs["Content-Type"] = "application/x-www-form-urlencoded"
            else:
                data = json.dumps(body).encode()
                hdrs["Content-Type"] = "application/json"
        req = urllib.request.Request(
            self.base + path, data=data, headers=hdrs, method=method
        )
        try:
            with self.opener.open(req, timeout=10) as res:
                return res.status, {k.lower(): v for k, v in res.headers.items()}, res.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            return exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read().decode("utf-8", "replace")

    def json(self, method, path, body=None, headers=None, form=False):
        status, _headers, text = self.request(method, path, body, headers, form)
        try:
            return status, json.loads(text) if text else {}
        except json.JSONDecodeError:
            return status, {"_raw": text}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def check(condition: bool, label: str, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"FAIL: {label} {detail}")
    print(f"ok: {label}")


def start_server(cmd: list[str], data_dir: Path, port: int, log: Path):
    proc = subprocess.Popen(
        cmd + ["--data-dir", str(data_dir), "--host", "127.0.0.1", "--port", str(port)],
        stdout=log.open("ab"),
        stderr=subprocess.STDOUT,
    )
    client = Client(f"http://127.0.0.1:{port}")
    deadline = time.time() + 60
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"server exited early rc={proc.returncode}; log: {log}")
        try:
            status, body = client.json("GET", "/api/health")
            if status == 200 and body.get("ok"):
                return proc, client
        except Exception:
            pass
        time.sleep(0.3)
    proc.kill()
    raise RuntimeError("server did not become healthy in 60s")


def stop_server(proc) -> None:
    proc.terminate()
    try:
        proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=10)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", default="", help="built PerioChartServer executable")
    parser.add_argument("--api-dir", default="", help="apps/api dir (source mode)")
    parser.add_argument("--data-dir", default="", help="default: temp dir")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()

    repo = Path(__file__).resolve().parents[2]
    if args.exe:
        cmd = [str(Path(args.exe).resolve())]
        cwd = None
    else:
        api_dir = Path(args.api_dir) if args.api_dir else repo / "apps" / "api"
        cmd = [sys.executable, "-m", "app.standalone"]
        cwd = str(api_dir)
    data_dir = Path(args.data_dir) if args.data_dir else Path(
        tempfile.mkdtemp(prefix="perio-smoke-")
    )
    data_dir.mkdir(parents=True, exist_ok=True)
    port = args.port or free_port()
    log = data_dir / "smoke-server.log"
    print(f"data_dir={data_dir} port={port} cmd={cmd}")

    def run_cmd(extra: list[str]) -> subprocess.CompletedProcess:
        return subprocess.run(
            cmd + extra, cwd=cwd, capture_output=True, text=True, timeout=60
        )

    # Popen needs cwd too; wrap start_server with env cwd via closure hack:
    orig_popen = subprocess.Popen

    def popen_with_cwd(argv, **kw):
        kw.setdefault("cwd", cwd)
        return orig_popen(argv, **kw)

    subprocess.Popen = popen_with_cwd  # type: ignore[misc]
    try:
        proc, client = start_server(cmd, data_dir, port, log)
        try:
            env_text = (data_dir / ".env").read_text(encoding="utf-8")
            check("PERIO_REQUIRE_EMAIL_CODE=false" in env_text, ".env email code off")
            jwt_line = next(
                line for line in env_text.splitlines() if line.startswith("JWT_SECRET=")
            )
            check(
                "change-me" not in jwt_line and len(jwt_line) > 30,
                ".env JWT secret generated",
            )
            check((data_dir / "setup.token").is_file(), "setup.token issued")

            status, body = client.json("GET", "/api/config")
            check(status == 503, "uninitialized API gated", f"{status} {body}")
            check(
                body.get("detail", {}).get("code") == "SYSTEM_NOT_INITIALIZED",
                "gate error code",
            )
            status, headers, _ = client.request("GET", "/")
            check(
                status in (301, 302, 303, 307, 308)
                and headers.get("location", "").endswith("/setup"),
                "local root redirects to /setup",
                f"{status} {headers.get('Location')}",
            )
            status, _h, text = client.request("GET", "/setup")
            check(status == 200 and "首次设置" in text, "setup page served")
            status, body = client.json("GET", "/api/setup/status")
            check(status == 200 and body["initialized"] is False, "setup status")

            payload = {
                "token": "wrong-token",
                "username": "admin",
                "email": "admin@example.com",
                "password": ADMIN_PW,
                "allow_register": True,
                "require_approval": False,
                "require_email_code": False,
                "host": "127.0.0.1",
                "port": port,
            }
            status, _ = client.json("POST", "/api/setup/complete", payload)
            check(status == 403, "wrong token rejected", str(status))
            token = (data_dir / "setup.token").read_text(encoding="utf-8").strip()
            status, _ = client.json(
                "POST",
                "/api/setup/complete",
                {**payload, "token": token},
                headers={"Host": "evil.example.com"},
            )
            check(status == 403, "foreign Host rejected", str(status))
            status, _ = client.json(
                "POST",
                "/api/setup/complete",
                {**payload, "token": token},
                headers={"X-Forwarded-For": "192.168.1.50"},
            )
            check(status == 403, "proxy header rejected", str(status))

            status, body = client.json(
                "POST", "/api/setup/complete", {**payload, "token": token}
            )
            check(status == 200 and body.get("ok"), "setup completes", f"{status} {body}")
            check(body.get("restartRequired") is False, "no restart needed")
            check(not (data_dir / "setup.token").exists(), "token consumed")
            status, _h, _t = client.request("GET", "/setup")
            check(status == 404, "setup closed after init", str(status))
            status, _ = client.json(
                "POST", "/api/setup/complete", {**payload, "token": token}
            )
            check(status == 404, "setup complete closed after init", str(status))

            status, headers, text = client.request("GET", "/")
            check(status == 200 and "<html" in text.lower(), "website at /")
            check("no-cache" in headers.get("cache-control", ""), "index no-cache")
            status, headers, _ = client.request("GET", "/app")
            check(
                status in (301, 302, 307, 308)
                and headers.get("location", "").endswith("/app/"),
                "/app redirects to /app/",
            )
            status, _h, text = client.request("GET", "/app/")
            check(status == 200 and "<html" in text.lower(), "workbench at /app/")
            asset = re.search(r"/app/assets/[\w.-]+\.js", text)
            if asset:
                status, headers, _ = client.request("GET", asset.group(0))
                check(status == 200, "workbench JS asset served")
                check(
                    "javascript" in headers.get("content-type", ""),
                    "JS content type",
                    headers.get("content-type", ""),
                )
                check(
                    "immutable" in headers.get("cache-control", ""),
                    "asset immutable cache",
                )
            status, body = client.json("GET", "/api/not-found")
            check(status == 404 and "detail" in body, "unknown API JSON 404")
            status, body = client.json("GET", "/api/config")
            check(
                status == 200
                and body.get("standalone") is True
                and body.get("emailCodeRequired") is False,
                "public config standalone",
                f"{status} {body}",
            )

            status, body = client.json(
                "POST",
                "/api/v1/auth/login",
                {"username": "admin", "password": ADMIN_PW},
                form=True,
            )
            check(status == 200 and body.get("access_token"), "admin login", str(body))
            admin = {"Authorization": f"Bearer {body['access_token']}"}

            for name in ("doctor1", "doctor2"):
                status, body = client.json(
                    "POST",
                    "/api/v1/auth/register",
                    {
                        "username": name,
                        "email": f"{name}@example.com",
                        "password": USER_PW,
                    },
                )
                check(status == 200, f"register {name} without email code", str(body))
            status, body = client.json(
                "POST",
                "/api/v1/auth/login",
                {"username": "doctor1", "password": USER_PW},
                form=True,
            )
            check(status == 200, "doctor login")
            doc = {"Authorization": f"Bearer {body['access_token']}"}
            status, patient = client.json(
                "POST",
                "/api/patients",
                {"name": "张三", "record_no": "SMOKE-1"},
                headers=doc,
            )
            check(status == 201, "create patient", str(patient))
            check(
                str(patient.get("created_at", "")).endswith("+00:00"),
                "timestamp carries timezone",
                str(patient.get("created_at")),
            )
            status, chart = client.json(
                "POST",
                f"/api/patients/{patient['id']}/charts",
                {"chart_date": "2026-12-23", "data": {"teeth": {}}},
                headers=doc,
            )
            check(status == 201, "create chart", str(chart))
            status, lock = client.json(
                "POST",
                f"/api/patients/{patient['id']}/lock",
                {"holder_id": "smoke-tab"},
                headers=doc,
            )
            check(status == 200 and lock.get("locked"), "edit lock acquire", str(lock))
            # Role separation: admins never touch workbench data.
            status, body = client.json("GET", "/api/patients", headers=admin)
            check(status == 403, "admin forbidden from workbench API", str(body))
            status, _h, text = client.request("GET", "/admin/")
            check(status == 200 and "管理界面" in text, "admin console at /admin/")
            # Desktop loopback exchange: one-time code -> HttpOnly cookie.
            status, body = client.json("POST", "/api/admin/desktop/code", {})
            check(status == 200 and body.get("code"), "desktop exchange code issued")
            status, headers, text = client.request(
                "POST", "/api/admin/desktop/exchange", {"code": body["code"]}
            )
            check(status == 200, "desktop exchange succeeds", text)
            cookie = headers.get("set-cookie", "")
            check("perio_admin_session=" in cookie and "HttpOnly" in cookie,
                  "admin session cookie is HttpOnly")
            status, body = client.json(
                "GET", "/api/admin/status",
                headers={"Cookie": cookie.split(";")[0]},
            )
            check(status == 200 and body.get("mode") == "desktop",
                  "admin status via cookie session", str(body)[:200])
        finally:
            stop_server(proc)

        # backup-db while stopped (installer also runs it pre-upgrade)
        result = run_cmd(["backup-db", "--data-dir", str(data_dir)])
        check(result.returncode == 0, "backup-db runs", result.stderr[-500:])
        backup_path = Path(result.stdout.strip().splitlines()[-1])
        check(backup_path.is_file(), "backup file exists", str(backup_path))
        conn = sqlite3.connect(backup_path)
        try:
            check(
                conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok",
                "backup integrity",
            )
            check(
                conn.execute("SELECT count(*) FROM patients").fetchone()[0] >= 1,
                "backup contains patient",
            )
        finally:
            conn.close()

        # Restart: data + initialized state persist, no new token.
        proc, client = start_server(cmd, data_dir, port, log)
        try:
            check(not (data_dir / "setup.token").exists(), "no token after restart")
            status, _h, _t = client.request("GET", "/setup")
            check(status == 404, "setup stays closed after restart")
            status, body = client.json(
                "POST",
                "/api/v1/auth/login",
                {"username": "doctor1", "password": USER_PW},
                form=True,
            )
            check(status == 200, "login after restart")
            doc = {"Authorization": f"Bearer {body['access_token']}"}
            status, body = client.json("GET", "/api/patients?q=SMOKE-1", headers=doc)
            check(
                status == 200 and body.get("total", 0) >= 1,
                "patient persists after restart",
                str(body)[:200],
            )
        finally:
            stop_server(proc)
    finally:
        subprocess.Popen = orig_popen  # type: ignore[misc]
    print("SMOKE PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
