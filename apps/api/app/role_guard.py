"""Role-domain separation: admins live in /admin/, users in the workbench.

The single admin account must never touch business data (patients,
charts, sync, desktop OAuth); normal users must never reach admin
APIs (account-kit's require_admin already enforces that side). This
module is the workbench-side guard plus the login ``next`` validator
shared by the admin console and the workbench frontend.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException

from account_kit.deps import get_current_user

ADMIN_WORKBENCH_FORBIDDEN = {
    "code": "ADMIN_WORKBENCH_FORBIDDEN",
    "message": "管理员账号不能使用工作台，请前往管理界面 /admin/",
}


def assert_not_admin(user) -> None:
    if bool(getattr(user, "is_admin", False)):
        raise HTTPException(status_code=403, detail=ADMIN_WORKBENCH_FORBIDDEN)


async def require_workbench_user(current_user=Depends(get_current_user)):
    """Authenticated normal user; admins get 403 on every workbench API."""
    assert_not_admin(current_user)
    return current_user


def safe_next(next_url: str | None, *, is_admin: bool) -> str:
    """Validate a post-login redirect target against the caller's domain.

    Only same-site absolute paths inside the caller's own domain are
    honoured (admin -> /admin..., user -> /app...); anything else
    (external URL, protocol-relative, backslash trick, cross-domain)
    falls back to that domain's home.
    """
    home = "/admin/" if is_admin else "/app/"
    if not next_url or not isinstance(next_url, str):
        return home
    candidate = next_url.strip()
    if (
        not candidate.startswith("/")
        or candidate.startswith("//")
        or "\\" in candidate
        or "://" in candidate
        or any(ord(ch) < 0x20 for ch in candidate)
    ):
        return home
    path = candidate.split("?", 1)[0].split("#", 1)[0]
    if is_admin:
        if path == "/admin" or path.startswith("/admin/"):
            return candidate
        return home
    if path == "/app" or path.startswith("/app/"):
        return candidate
    return home
