from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone

from account_kit.deps import get_current_user
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import Chart, ChartEditLock
from app.routers.common import get_owned_chart, get_owned_patient, latest_chart, touch
from app.schemas import ChartCreatePayload, ChartLockPayload, ChartUpdatePayload
from app.serializers import chart_detail

router = APIRouter(tags=["charts"])

# Edit lease: frontend heartbeats every ~30s, lease dies after 90s.
LOCK_TTL_SECONDS = 90


def _lock_conflict(lock: ChartEditLock) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "code": "CHART_LOCKED",
            "message": "该检查表正在被其他设备编辑，当前为只读",
            "expires_at": lock.expires_at.isoformat(),
        },
    )


async def _live_lock(db: AsyncSession, chart_id: uuid.UUID):
    lock = await db.get(ChartEditLock, chart_id)
    if lock is not None and lock.expires_at <= datetime.now(timezone.utc):
        await db.delete(lock)
        await db.flush()
        return None
    return lock


def _lock_body(lock: ChartEditLock) -> dict:
    return {
        "locked": True,
        "holder_id": lock.holder_id,
        "expires_at": lock.expires_at.isoformat(),
        "ttl_seconds": LOCK_TTL_SECONDS,
    }


@router.post("/api/patients/{patient_id}/charts", status_code=201)
async def create_chart(
    patient_id: uuid.UUID,
    payload: ChartCreatePayload,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    data = payload.data or {}
    if payload.copy_from_chart_id is not None:
        source = await get_owned_chart(db, user.id, payload.copy_from_chart_id)
        if source.patient_id == patient_id:
            data = source.data or {}
    latest = await latest_chart(db, user.id, patient_id)
    fields = payload.model_fields_set
    chart = Chart(
        owner_id=user.id,
        patient_id=patient_id,
        chart_date=payload.chart_date or date.today(),
        data=data,
        bone_loss_percent=(
            payload.bone_loss_percent
            if "bone_loss_percent" in fields
            else (latest.bone_loss_percent if latest else None)
        ),
        smoking=(
            payload.smoking
            if "smoking" in fields and payload.smoking is not None
            else (latest.smoking if latest else "")
        ),
        systemic=(
            payload.systemic
            if "systemic" in fields and payload.systemic is not None
            else (latest.systemic if latest else "")
        ),
    )
    db.add(chart)
    await touch(db, patient)
    await db.commit()
    await db.refresh(chart)
    return chart_detail(chart, patient)


@router.get("/api/charts/{chart_id}")
async def get_chart(
    chart_id: uuid.UUID,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    chart = await get_owned_chart(db, user.id, chart_id)
    patient = await get_owned_patient(db, user.id, chart.patient_id)
    return chart_detail(chart, patient)


@router.put("/api/charts/{chart_id}")
async def update_chart(
    chart_id: uuid.UUID,
    payload: ChartUpdatePayload,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    chart = await get_owned_chart(db, user.id, chart_id)
    patient = await get_owned_patient(db, user.id, chart.patient_id)
    lock = await _live_lock(db, chart_id)
    if lock is not None and lock.holder_id != payload.lock_holder_id:
        raise _lock_conflict(lock)
    if (
        payload.expected_version is not None
        and payload.expected_version != int(chart.version or 1)
    ):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "VERSION_CONFLICT",
                "message": "检查表已被其他设备修改",
                "version": int(chart.version or 1),
                "updated_at": chart.updated_at.isoformat(),
            },
        )
    fields = payload.model_fields_set
    if "chart_date" in fields and payload.chart_date is not None:
        chart.chart_date = payload.chart_date
    if "data" in fields and payload.data is not None:
        chart.data = payload.data
    if "bone_loss_percent" in fields:
        chart.bone_loss_percent = payload.bone_loss_percent
    if "smoking" in fields and payload.smoking is not None:
        chart.smoking = payload.smoking
    if "systemic" in fields and payload.systemic is not None:
        chart.systemic = payload.systemic
    await touch(db, chart)
    await touch(db, patient)
    await db.commit()
    await db.refresh(chart)
    return chart_detail(chart, patient)


@router.delete("/api/charts/{chart_id}")
async def delete_chart(
    chart_id: uuid.UUID,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    chart = await get_owned_chart(db, user.id, chart_id)
    patient = await get_owned_patient(db, user.id, chart.patient_id)
    chart.deleted_at = datetime.now(timezone.utc)
    await touch(db, chart)
    await touch(db, patient)
    await db.commit()
    return {"deleted": True}


@router.post("/api/charts/{chart_id}/lock")
async def acquire_lock(
    chart_id: uuid.UUID,
    payload: ChartLockPayload,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Acquire or renew the edit lease; 409 CHART_LOCKED if another live
    session holds it (the caller then opens read-only)."""
    await get_owned_chart(db, user.id, chart_id)
    now = datetime.now(timezone.utc)
    lock = await _live_lock(db, chart_id)
    if lock is not None and lock.holder_id != payload.holder_id:
        raise _lock_conflict(lock)
    if lock is None:
        lock = ChartEditLock(
            chart_id=chart_id,
            owner_id=user.id,
            holder_id=payload.holder_id,
            acquired_at=now,
            heartbeat_at=now,
            expires_at=now + timedelta(seconds=LOCK_TTL_SECONDS),
        )
        db.add(lock)
    else:
        lock.heartbeat_at = now
        lock.expires_at = now + timedelta(seconds=LOCK_TTL_SECONDS)
    await db.commit()
    await db.refresh(lock)
    return _lock_body(lock)


@router.post("/api/charts/{chart_id}/lock/heartbeat")
async def heartbeat_lock(
    chart_id: uuid.UUID,
    payload: ChartLockPayload,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_chart(db, user.id, chart_id)
    lock = await _live_lock(db, chart_id)
    if lock is None or lock.holder_id != payload.holder_id:
        raise HTTPException(
            status_code=409,
            detail={"code": "CHART_LOCK_LOST", "message": "编辑锁已失效"},
        )
    now = datetime.now(timezone.utc)
    lock.heartbeat_at = now
    lock.expires_at = now + timedelta(seconds=LOCK_TTL_SECONDS)
    await db.commit()
    await db.refresh(lock)
    return _lock_body(lock)


@router.post("/api/charts/{chart_id}/lock/release")
async def release_lock(
    chart_id: uuid.UUID,
    payload: ChartLockPayload,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_chart(db, user.id, chart_id)
    lock = await db.get(ChartEditLock, chart_id)
    if lock is not None and lock.holder_id == payload.holder_id:
        await db.delete(lock)
        await db.commit()
    return {"locked": False}
