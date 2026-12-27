"""Desktop sync protocol HTTP endpoints."""

from __future__ import annotations

import json
import uuid
from typing import Optional

from account_kit.deps import require_admin
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db import get_db
from app.sync_auth import (
    SyncContext,
    require_sync_enabled,
    require_sync_read,
    require_sync_write,
)
from app.sync_maintenance import run_sync_maintenance
from app.sync_service import get_preflight, get_snapshot, pull_changes, push_mutations

router = APIRouter(tags=["sync"])


class SyncMaintenancePayload(BaseModel):
    owner_id: Optional[uuid.UUID] = None
    dry_run: bool = False
    force_compact: bool = False


@router.get("/api/v1/sync/preflight")
async def sync_preflight(
    entity_type: Optional[str] = Query(default=None),
    cursor: Optional[str] = Query(default=None),
    limit: int = Query(default=500, ge=1, le=2000),
    ctx: SyncContext = Depends(require_sync_read),
    db: AsyncSession = Depends(get_db),
):
    return await get_preflight(
        db,
        ctx=ctx,
        entity_type=entity_type,
        cursor=cursor,
        limit=limit,
    )


@router.get("/api/v1/sync/snapshot")
async def sync_snapshot(
    snapshot_seq: Optional[int] = Query(default=None, ge=0),
    entity_type: Optional[str] = Query(default=None),
    cursor: Optional[str] = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    ctx: SyncContext = Depends(require_sync_read),
    db: AsyncSession = Depends(get_db),
):
    return await get_snapshot(
        db,
        ctx=ctx,
        snapshot_seq=snapshot_seq,
        entity_type=entity_type,
        cursor=cursor,
        limit=limit,
    )


@router.get("/api/v1/sync/pull")
async def sync_pull(
    after_seq: int = Query(..., ge=0),
    limit: int = Query(default=200, ge=1, le=500),
    ctx: SyncContext = Depends(require_sync_read),
    db: AsyncSession = Depends(get_db),
):
    return await pull_changes(
        db,
        ctx=ctx,
        after_seq=after_seq,
        limit=limit,
    )


@router.post("/api/v1/sync/push")
async def sync_push(
    request: Request,
    ctx: SyncContext = Depends(require_sync_write),
    db: AsyncSession = Depends(get_db),
):
    max_bytes = int(settings.SYNC_PUSH_MAX_BYTES)
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            if int(content_length) > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail={
                        "code": "PAYLOAD_TOO_LARGE",
                        "message": f"请求体不能超过 {max_bytes} 字节",
                    },
                )
        except ValueError:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_CONTENT_LENGTH", "message": "无效的 Content-Length"},
            )

    raw_body = await request.body()
    if len(raw_body) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail={
                "code": "PAYLOAD_TOO_LARGE",
                "message": f"请求体不能超过 {max_bytes} 字节",
            },
        )

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        raise HTTPException(
            status_code=422,
            detail={"code": "INVALID_JSON", "message": "请求体不是合法 JSON"},
        )

    return await push_mutations(db, ctx=ctx, payload=payload, request=request)


@router.post(
    "/api/v1/admin/sync/maintenance",
    dependencies=[Depends(require_sync_enabled)],
)
async def admin_sync_maintenance(
    payload: Optional[SyncMaintenancePayload] = None,
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    body = payload or SyncMaintenancePayload()
    return await run_sync_maintenance(
        db,
        owner_id=body.owner_id,
        dry_run=body.dry_run,
        force_compact=body.force_compact,
    )
