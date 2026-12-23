"""Desktop sync device management endpoints (authenticated by web JWT)."""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import SyncDevice
from app.role_guard import require_workbench_user
from app.sync_auth import (
    require_sync_enabled,
    revoke_all_user_sync_devices,
    revoke_sync_device,
)

router = APIRouter(
    prefix="/api/v1/sync/devices",
    tags=["sync-devices"],
    dependencies=[Depends(require_sync_enabled)],
)


def _serialize_device(d: SyncDevice) -> dict[str, Any]:
    return {
        "id": str(d.id),
        "client_id": d.client_id,
        "device_name": d.device_name,
        "platform": d.platform,
        "app_version": d.app_version,
        "created_at": d.created_at.isoformat() if d.created_at else None,
        "last_seen_at": d.last_seen_at.isoformat() if d.last_seen_at else None,
        "last_ip": d.last_ip,
        "revoked_at": d.revoked_at.isoformat() if d.revoked_at else None,
        "revoked_reason": d.revoked_reason,
    }


@router.get("")
async def list_devices(
    include_revoked: bool = False,
    current_user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(SyncDevice).where(SyncDevice.owner_id == current_user.id)
    if not include_revoked:
        stmt = stmt.where(SyncDevice.revoked_at.is_(None))
    stmt = stmt.order_by(SyncDevice.created_at.desc())
    rows = (await db.scalars(stmt)).all()
    return {"items": [_serialize_device(d) for d in rows]}


@router.delete("/{device_id}")
async def delete_device(
    device_id: uuid.UUID,
    current_user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    found = await revoke_sync_device(
        db,
        owner_id=current_user.id,
        device_id=device_id,
        reason="device_removed",
    )
    if not found:
        raise HTTPException(status_code=404, detail="设备不存在")
    await db.commit()
    return {"revoked": True, "device_id": str(device_id)}


@router.post("/revoke-all")
async def revoke_all_devices(
    current_user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    count = await revoke_all_user_sync_devices(
        db, current_user.id, reason="logout_all"
    )
    await db.commit()
    return {"revoked": True, "revoked_count": count}
