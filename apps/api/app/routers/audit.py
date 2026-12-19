from __future__ import annotations

import uuid

from account_kit.deps import get_current_user
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import (
    event_body,
    flush_chart_buffers,
    flush_patient_buffers,
    record_event,
    safe_audit,
    summarize,
)
from app.db import get_db
from app.models import AuditEvent
from app.routers.common import get_owned_chart, get_owned_patient
from app.schemas import AuditEventPayload

router = APIRouter(tags=["audit"])


async def _timeline(db: AsyncSession, user, *, patient_id=None, chart_id=None, limit: int):
    stmt = select(AuditEvent).where(AuditEvent.owner_id == user.id)
    if patient_id is not None:
        stmt = stmt.where(AuditEvent.patient_id == patient_id)
    if chart_id is not None:
        stmt = stmt.where(AuditEvent.chart_id == chart_id)
    stmt = stmt.order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.desc()).limit(limit)
    rows = (await db.execute(stmt)).scalars().all()
    include_env = bool(getattr(user, "is_admin", False))
    return {"items": [event_body(e, include_env=include_env) for e in rows]}


@router.get("/api/patients/{patient_id}/audit")
async def patient_audit(
    patient_id: uuid.UUID,
    limit: int = Query(100, ge=1, le=500),
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_patient(db, user.id, patient_id)
    async with safe_audit(db):
        await flush_patient_buffers(db, patient_id, user=user, expired_only=True)
    await db.commit()
    return await _timeline(db, user, patient_id=patient_id, limit=limit)


@router.get("/api/charts/{chart_id}/audit")
async def chart_audit(
    chart_id: uuid.UUID,
    limit: int = Query(100, ge=1, le=500),
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_chart(db, user.id, chart_id)
    async with safe_audit(db):
        await flush_chart_buffers(db, chart_id, user=user, expired_only=True)
    await db.commit()
    return await _timeline(db, user, chart_id=chart_id, limit=limit)


@router.post("/api/charts/{chart_id}/audit-events")
async def record_client_event(
    chart_id: uuid.UUID,
    payload: AuditEventPayload,
    request: Request,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Export/print markers: best-effort, never block the client action."""
    chart = await get_owned_chart(db, user.id, chart_id)
    async with safe_audit(db):
        await flush_chart_buffers(db, chart_id, user=user, request=request)
        await record_event(
            db,
            owner_id=user.id,
            user=user,
            entity_type="chart",
            entity_id=chart.id,
            action=payload.action,
            patient_id=chart.patient_id,
            chart_id=chart.id,
            summary=summarize(payload.action, []),
            request=request,
        )
    await db.commit()
    return {"recorded": True}
