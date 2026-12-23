"""OAuth 2.1 + PKCE endpoints under /api/v1/oauth/.

Login flow (revised from contract 5.2 to reuse existing login protections):
- GET /api/v1/oauth/authorize without a valid perio_oauth_sid cookie renders
  a minimal HTML login page. Its inline JS posts username/password to the
  existing /api/v1/auth/login endpoint, then exchanges the web Bearer JWT at
  POST /api/v1/oauth/session for the short-lived perio_oauth_sid cookie, and
  reloads to show the authorization confirmation page.
- No SSO button and no in-page captcha this phase (428 captcha responses
  prompt the user to sign in on the web app first or retry later).

Security headers: strict CSP, Cache-Control: no-store, X-Frame-Options: DENY,
X-Content-Type-Options: nosniff, Referrer-Policy: no-referrer.
Never logs code, state, code_verifier, access_token, refresh_token, or CSRF.
"""

from __future__ import annotations

import html
import uuid
from typing import Any, Optional
from urllib.parse import urlencode, urlparse

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from jose import JWTError
from sqlalchemy.ext.asyncio import AsyncSession

from account_kit.approval import assert_login_allowed
from account_kit.deps import user_from_access_token
from account_kit.i18n import AccountError
from account_kit.service import get_user_by_id
from app.account_kit_host import client_ip as resolve_client_ip
from app.config import settings
from app.db import get_db
from app.oauth_service import (
    AuthorizeParams,
    OAuthError,
    exchange_authorization_code,
    issue_auth_code,
    revoke_by_refresh_token,
    rotate_refresh_token,
    validate_authorize_params,
)
from app.role_guard import require_workbench_user
from app.sync_auth import (
    OAUTH_COOKIE_PATH,
    OAUTH_SESSION_COOKIE,
    SYNC_ACCESS_TYP,
    create_oauth_session_cookie,
    decode_sync_access_token,
    is_https_request,
    parse_oauth_session_cookie,
    require_sync_enabled,
    revoke_sync_device,
    verify_oauth_csrf,
)

router = APIRouter(
    prefix="/api/v1/oauth",
    tags=["oauth"],
    dependencies=[Depends(require_sync_enabled)],
)

_CSP_STATIC = (
    "default-src 'none'; form-action 'self'; style-src 'unsafe-inline'; "
    "base-uri 'none'; frame-ancestors 'none'"
)
_CSP_LOGIN = (
    "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; "
    "style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
)


def _csp_confirm(redirect_uri: str) -> str:
    """CSP for the confirmation page.

    Browsers enforce form-action against the whole redirect chain, so
    'self' alone blocks the 302 from POST /authorize/confirm to the
    desktop client's loopback callback (http://127.0.0.1:<port>/callback)
    and the login never completes. Allow exactly the validated
    redirect_uri origin (host/port already restricted to loopback by
    validate_redirect_uri) in addition to 'self' for switch-account.
    """
    parsed = urlparse(redirect_uri)
    loopback = f"http://127.0.0.1:{parsed.port}" if parsed.port else "http://127.0.0.1"
    return (
        f"default-src 'none'; form-action 'self' {loopback}; "
        "style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    )


_NO_STORE_HEADERS = {
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
}
_BASE_STYLE = """
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
background:#f5f7fa;color:#1f2937;margin:0;padding:24px;display:flex;
min-height:100vh;align-items:center;justify-content:center;box-sizing:border-box}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;
padding:28px;max-width:420px;width:100%;box-shadow:0 4px 16px rgba(0,0,0,.06)}
h1{font-size:18px;margin:0 0 12px}
p{font-size:14px;line-height:1.5;margin:8px 0;color:#4b5563}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
input[type=text],input[type=password]{width:100%;box-sizing:border-box;
padding:9px 10px;border:1px solid #d1d5db;border-radius:6px;font-size:14px}
.acct{background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;
padding:10px 12px;margin:12px 0;font-size:14px}
.btns{display:flex;gap:8px;margin-top:18px;flex-wrap:wrap}
button{flex:1;padding:10px 14px;border-radius:6px;font-size:14px;
cursor:pointer;border:1px solid transparent;font-weight:600}
.primary{background:#0f766e;color:#fff}
.secondary{background:#fff;color:#374151;border-color:#d1d5db}
.link{background:none;color:#0f766e;border:none;padding:6px 0;font-size:13px;
cursor:pointer;text-decoration:underline;margin-top:8px}
.err{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;
border-radius:6px;padding:8px 10px;font-size:13px;margin-top:12px}
.hidden{display:none}
"""


def _html_response(body: str, *, status_code: int = 200, csp: str = _CSP_STATIC) -> HTMLResponse:
    headers = {
        **_NO_STORE_HEADERS,
        "Content-Security-Policy": csp,
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    }
    return HTMLResponse(content=body, status_code=status_code, headers=headers)


def _page(title: str, inner: str) -> str:
    safe_title = html.escape(title, quote=True)
    return (
        "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        f"<title>{safe_title}</title><style>{_BASE_STYLE}</style></head>"
        f"<body><div class=\"card\">{inner}</div></body></html>"
    )


def _error_page(message: str, *, status_code: int = 400) -> HTMLResponse:
    safe_msg = html.escape(message, quote=True)
    inner = (
        "<h1>授权请求无效</h1>"
        f"<p class=\"err\">{safe_msg}</p>"
        "<p>请返回桌面客户端重新发起登录授权。</p>"
    )
    return _html_response(_page("授权错误 - Perio Chart", inner), status_code=status_code)


def _login_page(notice: Optional[str] = None) -> HTMLResponse:
    notice_html = ""
    if notice:
        notice_html = f"<div class=\"err\">{html.escape(notice, quote=True)}</div>"
    inner = f"""
<h1>登录 Perio Chart</h1>
<p>登录后将确认是否授权桌面客户端同步您的病例数据。</p>
{notice_html}
<form id="login-form" autocomplete="on">
  <label for="username">用户名</label>
  <input id="username" name="username" type="text" required autocomplete="username">
  <label for="password">密码</label>
  <input id="password" name="password" type="password" required autocomplete="current-password">
  <div id="err" class="err hidden" role="alert"></div>
  <div class="btns">
    <button id="submit-btn" class="primary" type="submit">登录</button>
  </div>
</form>
<script>
(function(){{
  var form = document.getElementById('login-form');
  var errEl = document.getElementById('err');
  var btn = document.getElementById('submit-btn');
  function showErr(msg){{
    errEl.textContent = msg;
    errEl.classList.remove('hidden');
  }}
  form.addEventListener('submit', async function(e){{
    e.preventDefault();
    errEl.classList.add('hidden');
    btn.disabled = true;
    try {{
      var username = document.getElementById('username').value.trim();
      var password = document.getElementById('password').value;
      var body = new URLSearchParams({{username: username, password: password}});
      var loginRes = await fetch('/api/v1/auth/login', {{
        method: 'POST',
        headers: {{'Content-Type': 'application/x-www-form-urlencoded'}},
        body: body.toString(),
        credentials: 'same-origin'
      }});
      if (loginRes.status === 428) {{
        showErr('需要图形验证码。当前授权页暂不支持验证码，请先在网页端登录处理或稍后重试。');
        return;
      }}
      var loginData = null;
      try {{ loginData = await loginRes.json(); }} catch (_) {{}}
      if (!loginRes.ok || !loginData || !loginData.access_token) {{
        var detail = (loginData && loginData.detail);
        var msg = (typeof detail === 'string') ? detail
          : (detail && detail.message) ? detail.message
          : '登录失败，请检查用户名和密码';
        showErr(msg);
        return;
      }}
      var sessRes = await fetch('/api/v1/oauth/session', {{
        method: 'POST',
        headers: {{'Authorization': 'Bearer ' + loginData.access_token}},
        credentials: 'same-origin'
      }});
      if (!sessRes.ok) {{
        var sessData = null;
        try {{ sessData = await sessRes.json(); }} catch (_) {{}}
        var sdetail = sessData && sessData.detail;
        showErr((sdetail && sdetail.message) || '创建授权会话失败，请稍后重试。');
        return;
      }}
      window.location.reload();
    }} catch (_) {{
      showErr('网络异常，请稍后重试。');
    }} finally {{
      btn.disabled = false;
    }}
  }});
}})();
</script>
"""
    return _html_response(
        _page("登录授权 - Perio Chart", inner),
        status_code=200,
        csp=_CSP_LOGIN,
    )


def _confirm_page(
    *,
    username: str,
    email: str,
    csrf_token: str,
    params: AuthorizeParams,
) -> HTMLResponse:
    def _hidden(name: str, value: str) -> str:
        return (
            f"<input type=\"hidden\" name=\"{html.escape(name, quote=True)}\" "
            f"value=\"{html.escape(value, quote=True)}\">"
        )

    scope_labels = {
        "sync:read": "读取患者与检查表数据",
        "sync:write": "写入与同步患者、检查表及偏好设置",
    }
    scope_items = "".join(
        f"<li>{html.escape(scope_labels.get(s, s), quote=True)} "
        f"<code>({html.escape(s, quote=True)})</code></li>"
        for s in params.scope.split()
    )
    hidden_fields = "".join(
        [
            _hidden("csrf_token", csrf_token),
            _hidden("client_id", params.client_id),
            _hidden("redirect_uri", params.redirect_uri),
            _hidden("code_challenge", params.code_challenge),
            _hidden("code_challenge_method", params.code_challenge_method),
            _hidden("state", params.state),
            _hidden("scope", params.scope),
        ]
    )
    inner = f"""
<h1>授权桌面客户端</h1>
<p>当前登录账号：</p>
<div class="acct">
  <strong>{html.escape(username, quote=True)}</strong><br>
  <span>{html.escape(email, quote=True)}</span>
</div>
<p>桌面客户端请求以下权限：</p>
<ul style="font-size:14px;color:#374151;padding-left:20px;margin:8px 0">{scope_items}</ul>
<form method="post" action="/api/v1/oauth/authorize/confirm">
  {hidden_fields}
  <div class="btns">
    <button class="secondary" type="submit" name="decision" value="deny">拒绝</button>
    <button class="primary" type="submit" name="decision" value="approve">确认授权</button>
  </div>
  <div style="text-align:center">
    <button class="link" type="submit" name="decision" value="switch">切换其他账号</button>
  </div>
</form>
"""
    return _html_response(
        _page("确认授权 - Perio Chart", inner),
        status_code=200,
        csp=_csp_confirm(params.redirect_uri),
    )


def _clear_session_cookie(response, request: Request) -> None:
    response.delete_cookie(
        key=OAUTH_SESSION_COOKIE,
        path=OAUTH_COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
    )


def _set_session_cookie(response, request: Request, value: str) -> None:
    response.set_cookie(
        key=OAUTH_SESSION_COOKIE,
        value=value,
        max_age=int(settings.SYNC_OAUTH_SESSION_TTL_SECONDS),
        path=OAUTH_COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
    )


async def _parse_request_params(request: Request) -> dict[str, Any]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/json" in content_type:
        try:
            data = await request.json()
        except Exception:
            return {}
        return data if isinstance(data, dict) else {}
    try:
        form = await request.form()
        return {k: str(v) for k, v in form.items()}
    except Exception:
        return {}


async def _optional_bearer_user_id(request: Request, db: AsyncSession) -> Optional[uuid.UUID]:
    header = request.headers.get("authorization") or ""
    if not header.lower().startswith("bearer "):
        return None
    raw = header[7:].strip()
    if not raw:
        return None
    # Try sync_access JWT first (derived secret), then web JWT (account-kit).
    try:
        payload = decode_sync_access_token(raw)
        if payload.get("typ") == SYNC_ACCESS_TYP:
            return uuid.UUID(str(payload.get("sub")))
    except (JWTError, ValueError, TypeError):
        pass
    try:
        user = await user_from_access_token(db, raw)
        return user.id
    except AccountError:
        return None


@router.post("/session")
async def create_oauth_session(
    request: Request,
    current_user=Depends(require_workbench_user),
):
    """Exchange a valid web Bearer JWT for a short-lived perio_oauth_sid cookie."""
    cookie_value, _csrf = create_oauth_session_cookie(current_user.id)
    res = JSONResponse({"ok": True}, status_code=200, headers=_NO_STORE_HEADERS)
    _set_session_cookie(res, request, cookie_value)
    return res


@router.get("/authorize")
async def oauth_authorize(
    request: Request,
    response_type: Optional[str] = None,
    client_id: Optional[str] = None,
    redirect_uri: Optional[str] = None,
    code_challenge: Optional[str] = None,
    code_challenge_method: Optional[str] = None,
    state: Optional[str] = None,
    scope: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    try:
        params = validate_authorize_params(
            response_type=response_type,
            client_id=client_id,
            redirect_uri=redirect_uri,
            code_challenge=code_challenge,
            code_challenge_method=code_challenge_method,
            state=state,
            scope=scope,
        )
    except OAuthError as exc:
        # Never redirect to an unvalidated redirect_uri.
        return _error_page(exc.description, status_code=400)

    raw_cookie = request.cookies.get(OAUTH_SESSION_COOKIE)
    session = parse_oauth_session_cookie(raw_cookie)
    if session is None:
        return _login_page()

    user_id, csrf_token = session
    user = await get_user_by_id(db, user_id)
    if user is None:
        res = _login_page(notice="登录会话已失效，请重新登录。")
        _clear_session_cookie(res, request)
        return res
    try:
        assert_login_allowed(user)
    except AccountError:
        res = _login_page(notice="当前账号不可用，请重新登录。")
        _clear_session_cookie(res, request)
        return res
    if bool(user.is_admin):
        # Admins live in /admin/ only; desktop sync OAuth is a
        # workbench-domain flow and refuses them outright.
        res = _error_page(
            "管理员账号不能授权桌面客户端同步，请使用普通用户账号。", status_code=403
        )
        _clear_session_cookie(res, request)
        return res

    return _confirm_page(
        username=user.username,
        email=user.email,
        csrf_token=csrf_token,
        params=params,
    )


@router.post("/authorize/confirm")
async def oauth_authorize_confirm(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    form = await _parse_request_params(request)
    try:
        params = validate_authorize_params(
            response_type="code",
            client_id=form.get("client_id"),
            redirect_uri=form.get("redirect_uri"),
            code_challenge=form.get("code_challenge"),
            code_challenge_method=form.get("code_challenge_method"),
            state=form.get("state"),
            scope=form.get("scope"),
        )
    except OAuthError as exc:
        return _error_page(exc.description, status_code=400)

    session = parse_oauth_session_cookie(request.cookies.get(OAUTH_SESSION_COOKIE))
    if session is None:
        return _error_page("授权会话已过期，请重新登录。", status_code=403)
    user_id, expected_csrf = session
    if not verify_oauth_csrf(form.get("csrf_token"), expected_csrf):
        return _error_page("CSRF 校验失败，请刷新页面后重试。", status_code=403)

    decision = (form.get("decision") or "").strip().lower()
    if decision == "switch":
        query = urlencode(
            {
                "response_type": "code",
                "client_id": params.client_id,
                "redirect_uri": params.redirect_uri,
                "code_challenge": params.code_challenge,
                "code_challenge_method": params.code_challenge_method,
                "state": params.state,
                "scope": params.scope,
            }
        )
        res = RedirectResponse(f"/api/v1/oauth/authorize?{query}", status_code=303)
        _clear_session_cookie(res, request)
        return res

    user = await get_user_by_id(db, user_id)
    if user is None:
        return _error_page("用户不存在或已禁用。", status_code=403)
    try:
        assert_login_allowed(user)
    except AccountError:
        return _error_page("用户不存在或已禁用。", status_code=403)
    if bool(user.is_admin):
        return _error_page(
            "管理员账号不能授权桌面客户端同步，请使用普通用户账号。", status_code=403
        )

    if decision == "deny":
        query = urlencode({"error": "access_denied", "state": params.state})
        res = RedirectResponse(
            f"{params.redirect_uri}?{query}",
            status_code=302,
            headers=_NO_STORE_HEADERS,
        )
        _clear_session_cookie(res, request)
        return res

    if decision != "approve":
        return _error_page("未知的授权操作。", status_code=400)

    raw_code = await issue_auth_code(db, user_id=user.id, params=params)
    query = urlencode({"code": raw_code, "state": params.state})
    res = RedirectResponse(
        f"{params.redirect_uri}?{query}",
        status_code=302,
        headers=_NO_STORE_HEADERS,
    )
    _clear_session_cookie(res, request)
    return res


@router.post("/token")
async def oauth_token(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    data = await _parse_request_params(request)
    grant_type = (data.get("grant_type") or "").strip()
    ip = resolve_client_ip(request)
    try:
        if grant_type == "authorization_code":
            payload = await exchange_authorization_code(
                db,
                code=str(data.get("code") or "").strip(),
                redirect_uri=str(data.get("redirect_uri") or "").strip(),
                client_id=str(data.get("client_id") or "").strip(),
                code_verifier=str(data.get("code_verifier") or "").strip(),
                device_id_raw=str(data.get("device_id") or "").strip(),
                device_name=str(data.get("device_name") or "").strip(),
                platform=str(data.get("platform") or "").strip(),
                app_version=str(data.get("app_version") or "").strip(),
                client_ip=ip,
            )
            return JSONResponse(payload, status_code=200, headers=_NO_STORE_HEADERS)

        if grant_type == "refresh_token":
            payload = await rotate_refresh_token(
                db,
                refresh_token=str(data.get("refresh_token") or "").strip(),
                client_id=str(data.get("client_id") or "").strip(),
                device_id_raw=str(data.get("device_id") or "").strip() or None,
                refresh_request_id=str(data.get("refresh_request_id") or "").strip() or None,
                client_ip=ip,
            )
            return JSONResponse(payload, status_code=200, headers=_NO_STORE_HEADERS)

        return JSONResponse(
            {
                "error": "unsupported_grant_type",
                "error_description": "仅支持 authorization_code 或 refresh_token",
            },
            status_code=400,
            headers=_NO_STORE_HEADERS,
        )
    except OAuthError as exc:
        return JSONResponse(
            exc.to_payload(),
            status_code=exc.status_code,
            headers=_NO_STORE_HEADERS,
        )


@router.post("/revoke")
async def oauth_revoke(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    data = await _parse_request_params(request)
    raw_token = str(data.get("token") or "").strip()
    device_id_raw = str(data.get("device_id") or "").strip()
    auth_user_id = await _optional_bearer_user_id(request, db)

    if raw_token:
        # If Authorization header is present, scope revocation to that user.
        if (request.headers.get("authorization") or "").strip() and auth_user_id is None:
            raise HTTPException(
                status_code=401,
                detail={"code": "AUTH_INVALID", "message": "无效的认证凭据"},
                headers={"WWW-Authenticate": "Bearer"},
            )
        await revoke_by_refresh_token(db, raw_token=raw_token, owner_id=auth_user_id)
        return JSONResponse({"revoked": True}, status_code=200, headers=_NO_STORE_HEADERS)

    if device_id_raw:
        if auth_user_id is None:
            raise HTTPException(
                status_code=401,
                detail={"code": "AUTH_INVALID", "message": "吊销设备需要认证凭据"},
                headers={"WWW-Authenticate": "Bearer"},
            )
        try:
            device_id = uuid.UUID(device_id_raw)
        except ValueError:
            return JSONResponse(
                {"error": "invalid_request", "error_description": "device_id 必须是合法 UUID"},
                status_code=400,
                headers=_NO_STORE_HEADERS,
            )
        await revoke_sync_device(
            db,
            owner_id=auth_user_id,
            device_id=device_id,
            reason="revoke",
        )
        await db.commit()
        return JSONResponse({"revoked": True}, status_code=200, headers=_NO_STORE_HEADERS)

    return JSONResponse(
        {"error": "invalid_request", "error_description": "缺少 token 或 device_id"},
        status_code=400,
        headers=_NO_STORE_HEADERS,
    )
