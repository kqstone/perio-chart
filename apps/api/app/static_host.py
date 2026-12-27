"""Same-origin static hosting for the standalone install.

Mirrors the Docker nginx layout: website at /, workbench at /app/,
API under /api (registered before these routes). Hashed assets are
immutable-cached, entry HTML is no-cache, unknown /api paths stay
JSON 404 instead of falling back to the website SPA.
"""

from __future__ import annotations

import logging
import mimetypes
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse

logger = logging.getLogger(__name__)

# Some Windows installs map .js to text/plain in the registry, which
# makes browsers refuse ES modules. Pin the types we serve.
for _ext, _type in {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".mp4": "video/mp4",
    ".webmanifest": "application/manifest+json",
}.items():
    mimetypes.add_type(_type, _ext)

_IMMUTABLE = "public, max-age=31536000, immutable"
_NO_CACHE = "no-cache, no-store, must-revalidate"

_PLACEHOLDER = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>PerioChart</title></head>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;line-height:1.7">
<h1 style="font-size:22px">前端资源未找到</h1>
<p>服务已启动，但官网/工作台的构建产物不在预期位置。请重新安装完整安装包，
或检查 PERIO_WEB_DIST / PERIO_WEBSITE_DIST 配置。</p>
</body></html>"""


def _serve(dist: Path | None, rel: str) -> FileResponse | HTMLResponse | JSONResponse:
    if dist is None:
        if rel.startswith("assets/"):
            return JSONResponse(status_code=404, content={"detail": "not found"})
        return HTMLResponse(_PLACEHOLDER)
    index = dist / "index.html"
    if rel:
        target = (dist / rel).resolve()
        if target.is_relative_to(dist.resolve()) and target.is_file():
            cache = _IMMUTABLE if rel.startswith("assets/") else _NO_CACHE
            return FileResponse(target, headers={"Cache-Control": cache})
        if rel.startswith("assets/"):
            return JSONResponse(status_code=404, content={"detail": "not found"})
    return FileResponse(index, headers={"Cache-Control": _NO_CACHE})


def _has_admin_cookie(request: Request) -> bool:
    raw = request.cookies.get("perio_admin_session") or ""
    if not raw:
        return False
    try:
        from jose import jwt

        from app.config import settings

        payload = jwt.decode(raw, settings.JWT_SECRET, algorithms=["HS256"])
        return bool(payload.get("is_admin"))
    except Exception:
        return False


def mount_static(app: FastAPI, *, web_dist: Path | None, website_dist: Path | None) -> None:
    if web_dist is None:
        logger.warning("workbench dist not found; /app/ will show a placeholder")
    if website_dist is None:
        logger.warning("website dist not found; / will show a placeholder")

    @app.get("/app", include_in_schema=False)
    async def app_redirect():
        return RedirectResponse(url="/app/", status_code=307)

    @app.get("/app/{path:path}", include_in_schema=False)
    async def workbench(request: Request, path: str):
        # Admins live in /admin/ only: a valid admin session cookie
        # bounces workbench visits there server-side (the SPA also
        # redirects after login for the Bearer-token case).
        if _has_admin_cookie(request):
            return RedirectResponse(url="/admin/", status_code=307)
        return _serve(web_dist, path)

    @app.get("/{path:path}", include_in_schema=False)
    async def website(request: Request, path: str):
        if path == "api" or path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": "not found"})
        return _serve(website_dist, path)
