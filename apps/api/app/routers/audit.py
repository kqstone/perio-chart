from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from account_kit.deps import get_current_user, require_admin
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import delete, or_, select, text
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
from app.models import AuditEvent, ChartSnapshot
from app.routers.common import get_owned_chart, get_owned_patient
from app.schemas import AuditEventPayload, AuditPurgePayload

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


RISK_ACTIONS = ("lock.takeover", "chart.force_overwrite", "chart.delete", "patient.delete")
KEY_SNAPSHOT_REASONS = ("create", "pre_delete", "pre_overwrite")


@router.get("/api/admin/audit")
async def admin_audit(
    since: datetime | None = None,
    until: datetime | None = None,
    actor: str | None = None,
    action: str | None = None,
    risk_only: bool = False,
    cursor_at: datetime | None = None,
    cursor_id: uuid.UUID | None = None,
    limit: int = Query(50, ge=1, le=200),
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Site-wide business audit (admin only), cursor-paginated newest first."""
    stmt = select(AuditEvent)
    if since is not None:
        stmt = stmt.where(AuditEvent.occurred_at >= since)
    if until is not None:
        stmt = stmt.where(AuditEvent.occurred_at < until)
    if actor:
        stmt = stmt.where(AuditEvent.actor_name.ilike(f"%{actor}%"))
    if action:
        actions = [a.strip() for a in action.split(",") if a.strip()]
        if actions:
            stmt = stmt.where(AuditEvent.action.in_(actions))
    if risk_only:
        stmt = stmt.where(AuditEvent.action.in_(RISK_ACTIONS))
    if cursor_at is not None and cursor_id is not None:
        stmt = stmt.where(
            or_(
                AuditEvent.occurred_at < cursor_at,
                (AuditEvent.occurred_at == cursor_at) & (AuditEvent.id < cursor_id),
            )
        )
    stmt = stmt.order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.desc()).limit(limit + 1)
    rows = (await db.execute(stmt)).scalars().all()
    page = rows[:limit]
    items = []
    for e in page:
        body = event_body(e, include_env=True)
        body["owner_id"] = str(e.owner_id)
        body["actor_user_id"] = str(e.actor_user_id) if e.actor_user_id else None
        items.append(body)
    next_cursor = None
    if len(rows) > limit and page:
        last = page[-1]
        next_cursor = {"cursor_at": last.occurred_at.isoformat(), "cursor_id": str(last.id)}
    return {"items": items, "next_cursor": next_cursor}


@router.post("/api/admin/audit/purge")
async def admin_audit_purge(
    payload: AuditPurgePayload,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """Controlled retention purge: temporarily disable the append-only
    triggers inside this transaction, delete expired rows, re-enable,
    and record the purge itself as an audit event. Risk events and
    key-node snapshots are kept longer. Manual trigger only."""
    now = datetime.now(timezone.utc)
    audit_cutoff = now - timedelta(days=payload.audit_days)
    risk_cutoff = now - timedelta(days=payload.risk_days)
    snapshot_cutoff = now - timedelta(days=payload.snapshot_days)
    await db.execute(text("ALTER TABLE audit_events DISABLE TRIGGER trg_audit_events_append_only"))
    await db.execute(
        text("ALTER TABLE chart_snapshots DISABLE TRIGGER trg_chart_snapshots_append_only")
    )
    try:
        res = await db.execute(
            delete(AuditEvent).where(
                or_(
                    (AuditEvent.action.notin_(RISK_ACTIONS))
                    & (AuditEvent.occurred_at < audit_cutoff),
                    (AuditEvent.action.in_(RISK_ACTIONS))
                    & (AuditEvent.occurred_at < risk_cutoff),
                )
            )
        )
        purged_events = res.rowcount or 0
        res = await db.execute(
            delete(ChartSnapshot).where(
                ChartSnapshot.reason.notin_(KEY_SNAPSHOT_REASONS),
                ChartSnapshot.created_at < snapshot_cutoff,
            )
        )
        purged_snapshots = res.rowcount or 0
    finally:
        await db.execute(
            text("ALTER TABLE audit_events ENABLE TRIGGER trg_audit_events_append_only")
        )
        await db.execute(
            text("ALTER TABLE chart_snapshots ENABLE TRIGGER trg_chart_snapshots_append_only")
        )
    await record_event(
        db,
        owner_id=admin.id,
        user=admin,
        entity_type="audit_admin",
        entity_id=None,
        action="audit.purge",
        summary=(
            f"审计保留期清理：删除事件 {purged_events} 条、快照 {purged_snapshots} 份"
            f"（审计 {payload.audit_days} 天/风险 {payload.risk_days} 天"
            f"/快照 {payload.snapshot_days} 天）"
        ),
        metadata={
            "purged_events": purged_events,
            "purged_snapshots": purged_snapshots,
            "audit_days": payload.audit_days,
            "risk_days": payload.risk_days,
            "snapshot_days": payload.snapshot_days,
        },
        request=request,
    )
    await db.commit()
    return {"purged_events": purged_events, "purged_snapshots": purged_snapshots}
