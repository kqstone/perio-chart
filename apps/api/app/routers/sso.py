"""SSO relying-party endpoints under /api/v1/auth/sso/ (course IdP).

Local password login/register stay untouched; these routes only add the
Gingiva-account path. When SSO is disabled or unconfigured, status
reports enabled=false and every other endpoint rejects.
"""

from __future__ import annotations

from typing import Optional

from account_kit.deps import get_current_user, user_from_access_token
from account_kit.i18n import AccountError
from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from fastapi.security import OAuth2PasswordBearer
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app import sso_service
from app.db import get_db

router = APIRouter(prefix="/api/v1/auth/sso", tags=["sso"])
_oauth2 = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


class SsoFinishBody(BaseModel):
    code: str = Field(min_length=1)
    state: str = Field(min_length=1)


class SsoBindExistingBody(BaseModel):
    bind_ticket: str = Field(min_length=1)
    username: str = Field(min_length=1)
    password: str = ""
    captcha_id: Optional[str] = None
    captcha_code: Optional[str] = None


class SsoCreateAccountBody(BaseModel):
    bind_ticket: str = Field(min_length=1)


async def _optional_user(
    token: Optional[str] = Depends(_oauth2),
    db: AsyncSession = Depends(get_db),
):
    if not token:
        return None
    try:
        return await user_from_access_token(db, token)
    except AccountError:
        # A stale token must not block a fresh SSO login; bind mode
        # re-checks identity against the state row in the service.
        return None


@router.get("/status")
async def sso_status():
    return sso_service.status_payload()


@router.post("/start")
async def sso_start(db: AsyncSession = Depends(get_db)):
    url = await sso_service.start_authorization(db)
    return {"url": url}


@router.get("/start")
async def sso_start_redirect(db: AsyncSession = Depends(get_db)):
    url = await sso_service.start_authorization(db)
    return RedirectResponse(url, status_code=302)


@router.post("/bind/start")
async def sso_bind_start(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Logged-in user proactively binds their account (no UI yet)."""
    url = await sso_service.start_authorization(
        db, mode="bind", bind_user=current_user
    )
    return {"url": url}


@router.post("/finish")
async def sso_finish(
    body: SsoFinishBody,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(_optional_user),
):
    return await sso_service.finish_authorization(
        db,
        code=body.code,
        state=body.state,
        current_user=current_user,
        request=request,
    )


@router.post("/bind-existing")
async def sso_bind_existing(
    body: SsoBindExistingBody,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    return await sso_service.bind_existing(
        db,
        request,
        bind_ticket=body.bind_ticket,
        username=body.username,
        password=body.password,
        captcha_id=body.captcha_id or "",
        captcha_code=body.captcha_code or "",
    )


@router.post("/create-account")
async def sso_create_account(
    body: SsoCreateAccountBody,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    return await sso_service.create_account(
        db, request, bind_ticket=body.bind_ticket
    )
