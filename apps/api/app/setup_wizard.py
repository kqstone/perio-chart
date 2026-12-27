"""First-run /setup wizard for the standalone install.

Security model: the wizard is reachable only until initialization
completes, only from the server machine itself (loopback peer +
loopback Host header, no proxy headers — DNS-rebinding guard), and
only with a one-time token written to <data>/setup.token at startup
(readable by whoever can read the data directory, i.e. the local
admin who installed it). Completing setup creates the single admin,
persists the registration switches, writes the initialized marker,
deletes the token and closes the wizard permanently (404 afterwards,
including across restarts).

While uninitialized, a gate middleware answers 503
SYSTEM_NOT_INITIALIZED for every API except health/setup, redirects
local page visits to /setup and shows remote visitors a notice page
that leaks nothing about the token.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import logging
import secrets
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.middleware.base import BaseHTTPMiddleware

from account_kit import AdminSetupError, ensure_admin, seed_defaults
from account_kit.config import get_config
from account_kit.models import User
from app.config import settings
from app.db import async_session_maker, get_db
from app.env_file import update_env_file
from app.models import AppSetting
from app.settings_store import get_registration_settings, update_registration_settings

logger = logging.getLogger(__name__)

INITIALIZED_KEY = "initialized"
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
_MAX_TOKEN_FAILURES = 10
_TOKEN_WINDOW_SECONDS = 600


class SetupState:
    """Mutable standalone state shared by wizard, gate and entry point."""

    def __init__(self, data_dir: Path, *, initialized: bool, listen_host: str, listen_port: int):
        self.data_dir = data_dir
        self.initialized = initialized
        self.listen_host = listen_host
        self.listen_port = listen_port
        self.token_hash: str | None = None
        self.lock = asyncio.Lock()
        self.failures: list[float] = []

    @property
    def token_path(self) -> Path:
        return self.data_dir / "setup.token"

    def issue_token(self) -> str:
        token = secrets.token_urlsafe(32)
        self.token_hash = hashlib.sha256(token.encode()).hexdigest()
        self.token_path.write_text(token + "\n", encoding="utf-8")
        try:
            self.token_path.chmod(0o600)
        except OSError:
            pass  # Windows ACLs come from the data directory itself.
        return token

    def check_token(self, supplied: str) -> bool:
        if not self.token_hash or not supplied:
            return False
        digest = hashlib.sha256(supplied.encode()).hexdigest()
        return hmac.compare_digest(digest, self.token_hash)

    def consume_token(self) -> None:
        self.token_hash = None
        try:
            self.token_path.unlink(missing_ok=True)
        except OSError:
            logger.warning("could not delete %s", self.token_path)


async def read_initialized() -> bool:
    """Initialized = marker present or an admin already exists.

    The admin check makes restored/migrated databases (marker lost)
    safe: the wizard never reopens over an existing admin.
    """
    async with async_session_maker() as db:
        marker = await db.get(AppSetting, INITIALIZED_KEY)
        if marker is not None and marker.value:
            return True
        admin = (
            await db.execute(select(User).where(User.is_admin.is_(True)))
        ).scalars().first()
        if admin is not None:
            await _write_marker(db)
            return True
        return False


async def _write_marker(db: AsyncSession) -> None:
    row = await db.get(AppSetting, INITIALIZED_KEY)
    now = datetime.now(timezone.utc)
    if row is None:
        db.add(AppSetting(key=INITIALIZED_KEY, value=True, updated_at=now))
    else:
        row.value = True
        row.updated_at = now
    await db.commit()


def is_local_request(request: Request) -> bool:
    """Loopback peer + loopback Host + no proxy headers."""
    if request.headers.get("x-forwarded-for") or request.headers.get("forwarded"):
        return False
    peer = request.client.host if request.client else ""
    try:
        if not ipaddress.ip_address(peer).is_loopback:
            return False
    except ValueError:
        return False
    host = (request.headers.get("host") or "").strip().lower()
    if host.startswith("["):
        hostname = host[1:].split("]")[0]
    else:
        hostname = host.split(":")[0]
    return hostname in _LOOPBACK_HOSTS


def _require_local_setup(request: Request, state: SetupState) -> None:
    if state.initialized:
        raise HTTPException(status_code=404, detail="not found")
    if not is_local_request(request):
        raise HTTPException(
            status_code=403,
            detail="首次设置只能在服务器本机打开，请在服务器上访问 http://127.0.0.1 的 /setup 页面",
        )


class SetupPayload(BaseModel):
    token: str = Field(min_length=1, max_length=256)
    username: str = Field(min_length=1, max_length=50)
    email: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=1, max_length=256)
    allow_register: bool = True
    require_approval: bool = False
    require_email_code: bool = False
    host: str = Field(default="0.0.0.0", max_length=64)
    port: int = Field(default=8080, ge=1, le=65535)


def build_setup_router(state: SetupState) -> APIRouter:
    router = APIRouter(tags=["setup"])

    @router.get("/setup", response_class=HTMLResponse)
    async def setup_page(request: Request):
        _require_local_setup(request, state)
        return HTMLResponse(
            _SETUP_HTML,
            headers={
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.get("/api/setup/status")
    async def setup_status(request: Request, db: AsyncSession = Depends(get_db)):
        _require_local_setup(request, state)
        registration = await get_registration_settings(db)
        return {
            "initialized": False,
            "allowRegister": registration["allowRegister"],
            "requireApproval": registration["requireApproval"],
            "requireEmailCode": settings.PERIO_REQUIRE_EMAIL_CODE,
            "host": settings.PERIO_HOST,
            "port": settings.PERIO_PORT,
            "insecureHttpNotice": True,
        }

    @router.post("/api/setup/complete")
    async def setup_complete(
        payload: SetupPayload, request: Request, db: AsyncSession = Depends(get_db)
    ):
        _require_local_setup(request, state)
        async with state.lock:
            if state.initialized:
                raise HTTPException(status_code=404, detail="not found")
            now = time.monotonic()
            state.failures = [
                t for t in state.failures if now - t < _TOKEN_WINDOW_SECONDS
            ]
            if len(state.failures) >= _MAX_TOKEN_FAILURES:
                raise HTTPException(
                    status_code=429, detail="尝试次数过多，请稍后再试或重启服务重新生成令牌"
                )
            if not state.check_token(payload.token.strip()):
                state.failures.append(now)
                raise HTTPException(
                    status_code=403,
                    detail="设置令牌不正确，请查看数据目录 setup.token 文件中的最新令牌",
                )
            if payload.host not in ("0.0.0.0", "127.0.0.1"):
                raise HTTPException(
                    status_code=400, detail="监听地址只能选 0.0.0.0（局域网）或 127.0.0.1（仅本机）"
                )
            await seed_defaults(db)
            try:
                admin = await ensure_admin(
                    db, payload.username.strip(), payload.email.strip(), payload.password
                )
            except AdminSetupError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            await update_registration_settings(
                db,
                allow_register=payload.allow_register,
                require_approval=payload.require_approval,
            )
            await _write_marker(db)
            # Persist env-owned choices; host/port/email-code take
            # effect on the next service start (email-code also flips
            # live below so registration works immediately).
            env_path = state.data_dir / ".env"
            try:
                update_env_file(
                    env_path,
                    {
                        "PERIO_HOST": payload.host,
                        "PERIO_PORT": str(payload.port),
                        "PERIO_ALLOW_REGISTER": str(payload.allow_register).lower(),
                        "PERIO_REQUIRE_APPROVAL": str(payload.require_approval).lower(),
                        "PERIO_REQUIRE_EMAIL_CODE": str(
                            payload.require_email_code
                        ).lower(),
                    },
                )
            except OSError:
                logger.exception("could not persist setup choices to %s", env_path)
            settings.PERIO_REQUIRE_EMAIL_CODE = payload.require_email_code
            try:
                get_config().register_email_code_required = payload.require_email_code
                get_config().require_approval = payload.require_approval
            except Exception:
                pass
            restart_required = (
                payload.host != state.listen_host or payload.port != state.listen_port
            )
            state.initialized = True
            state.consume_token()
            logger.info("setup completed, admin=%s", admin.username)
            return {
                "ok": True,
                "username": admin.username,
                "restartRequired": restart_required,
                "host": payload.host,
                "port": payload.port,
            }

    return router


class UninitializedGate(BaseHTTPMiddleware):
    """503 everything except health/setup/static until setup completes."""

    def __init__(self, app, state: SetupState):
        super().__init__(app)
        self.state = state

    async def dispatch(self, request: Request, call_next):
        if self.state.initialized:
            return await call_next(request)
        path = request.url.path
        if path in ("/health", "/api/health", "/setup") or path.startswith(
            "/api/setup/"
        ):
            return await call_next(request)
        if path.startswith("/api/"):
            return JSONResponse(
                status_code=503,
                content={
                    "detail": {
                        "code": "SYSTEM_NOT_INITIALIZED",
                        "message": "系统尚未完成首次设置，请管理员在服务器本机打开 /setup",
                    }
                },
            )
        if request.method in ("GET", "HEAD") and is_local_request(request):
            return RedirectResponse(url="/setup", status_code=307)
        return HTMLResponse(_NOTICE_HTML, status_code=503)


_NOTICE_HTML = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>PerioChart 尚未完成首次设置</title></head>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;line-height:1.7">
<h1 style="font-size:22px">PerioChart 尚未完成首次设置</h1>
<p>请管理员在服务器本机打开首次设置页面完成初始化，之后即可从院内网络访问。</p>
</body></html>"""

_SETUP_HTML = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PerioChart 首次设置</title>
<style>
body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#f5f7fa;margin:0}
main{max-width:560px;margin:6vh auto;background:#fff;border-radius:12px;padding:28px 32px;box-shadow:0 2px 16px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 6px} .sub{color:#666;font-size:14px;line-height:1.6}
label{display:block;margin:16px 0 6px;font-size:14px;font-weight:600}
input,select{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #ccd;border-radius:8px;font-size:15px}
.row{display:flex;gap:16px}.row>div{flex:1}
.check{display:flex;align-items:center;gap:8px;font-weight:400;margin:10px 0}
.check input{width:auto}
.warn{background:#fff7e6;border:1px solid #ffd591;border-radius:8px;padding:10px 14px;font-size:13px;line-height:1.6;margin:16px 0}
button{width:100%;margin-top:20px;padding:12px;border:0;border-radius:8px;background:#1677ff;color:#fff;font-size:16px;cursor:pointer}
button:disabled{background:#9db9dd}
#msg{margin-top:14px;font-size:14px;line-height:1.6;white-space:pre-wrap}
.err{color:#c0392b}.ok{color:#1e7e34}
</style></head><body><main>
<h1>PerioChart 首次设置</h1>
<p class="sub">创建管理员账号并确认院内访问方式。设置完成后本页面将永久关闭，
其他医生可在工作台自行注册（是否需要审批见下方选项）。管理员账号只能进入管理界面，不能使用工作台。</p>
<div class="warn">当前为内网 HTTP 明文传输，账号密码与病历数据在局域网内不加密。
请只在可信院内网络使用，不要把端口映射到公网。</div>
<form id="f">
<label>设置令牌（数据目录 setup.token 文件内容，安装完成页打开时自动填入）</label>
<input id="token" autocomplete="off" required>
<label>管理员用户名</label>
<input id="username" value="admin" autocomplete="username" required>
<label>管理员邮箱（用于找回密码等通知，可填常用邮箱）</label>
<input id="email" type="email" value="admin@example.com" autocomplete="email" required>
<label>管理员密码（至少 8 位，含字母、数字和特殊字符）</label>
<input id="password" type="password" autocomplete="new-password" required>
<label>再次输入密码</label>
<input id="password2" type="password" autocomplete="new-password" required>
<div class="row">
<div><label>访问范围</label>
<select id="host">
<option value="0.0.0.0">院内局域网可访问（推荐）</option>
<option value="127.0.0.1">仅本机访问</option>
</select></div>
<div><label>端口</label>
<input id="port" type="number" min="1" max="65535" value="8080" required></div>
</div>
<p class="sub">改端口或访问范围后需重启 PerioChart 服务生效，
并同步修改 Windows 防火墙入站规则的端口。</p>
<label class="check"><input type="checkbox" id="allow" checked>开放注册（医生可自行注册账号）</label>
<label class="check"><input type="checkbox" id="approval">注册需要管理员审批（内网默认关）</label>
<label class="check"><input type="checkbox" id="emailcode">注册需要邮箱验证码（需另行配置 SMTP，内网默认关）</label>
<button id="btn" type="submit">完成设置</button>
<div id="msg"></div>
</form></main>
<script>
const q = new URLSearchParams(location.search);
if (q.get('token')) document.getElementById('token').value = q.get('token');
fetch('/api/setup/status').then(r => r.json()).then(s => {
  if (s.port) document.getElementById('port').value = s.port;
  if (s.host) document.getElementById('host').value = s.host;
  document.getElementById('allow').checked = !!s.allowRegister;
  document.getElementById('approval').checked = !!s.requireApproval;
  document.getElementById('emailcode').checked = !!s.requireEmailCode;
}).catch(() => {});
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('msg');
  const btn = document.getElementById('btn');
  const pw = document.getElementById('password').value;
  if (pw !== document.getElementById('password2').value) {
    msg.className = 'err'; msg.textContent = '两次输入的密码不一致'; return;
  }
  btn.disabled = true; msg.className = ''; msg.textContent = '正在设置…';
  try {
    const res = await fetch('/api/setup/complete', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        token: document.getElementById('token').value.trim(),
        username: document.getElementById('username').value.trim(),
        email: document.getElementById('email').value.trim(),
        password: pw,
        allow_register: document.getElementById('allow').checked,
        require_approval: document.getElementById('approval').checked,
        require_email_code: document.getElementById('emailcode').checked,
        host: document.getElementById('host').value,
        port: Number(document.getElementById('port').value),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = body.detail;
      throw new Error(typeof d === 'string' ? d : (d && d.message) || ('设置失败（' + res.status + '）'));
    }
    msg.className = 'ok';
    msg.textContent = body.restartRequired
      ? '设置完成。监听地址/端口已变更，请重启 PerioChart 服务（并确认防火墙端口）后从托盘打开管理界面。'
      : '设置完成，正在进入管理界面…';
    if (!body.restartRequired) setTimeout(() => { location.href = '/admin/'; }, 800);
  } catch (err) {
    msg.className = 'err'; msg.textContent = err.message; btn.disabled = false;
  }
});
</script></body></html>"""
