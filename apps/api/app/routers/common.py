from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Chart, Patient


def not_found() -> HTTPException:
    # Cross-owner access is indistinguishable from missing (no existence leak).
    return HTTPException(status_code=404, detail="未找到")


async def touch(db: AsyncSession, row, *, bump_version: bool = True) -> None:
    """Bump optimistic-lock version and updated_at on a business write.

    server_seq is allocated separately by app.sync_changelog.append_changelog
    (per-owner sync_owner_counters) rather than the legacy global sync_seq.
    """
    del db
    if bump_version:
        row.version = int(row.version or 1) + 1
    row.updated_at = datetime.now(timezone.utc)


async def get_owned_patient(db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID):
    patient = await db.scalar(
        select(Patient).where(
            Patient.id == patient_id,
            Patient.owner_id == owner_id,
            Patient.deleted_at.is_(None),
        )
    )
    if patient is None:
        raise not_found()
    return patient


async def get_owned_chart(db: AsyncSession, owner_id: uuid.UUID, chart_id: uuid.UUID):
    chart = await db.scalar(
        select(Chart).where(
            Chart.id == chart_id,
            Chart.owner_id == owner_id,
            Chart.deleted_at.is_(None),
        )
    )
    if chart is None:
        raise not_found()
    return chart


async def patient_charts(db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID):
    result = await db.execute(
        select(Chart)
        .where(
            Chart.patient_id == patient_id,
            Chart.owner_id == owner_id,
            Chart.deleted_at.is_(None),
        )
        .order_by(Chart.chart_date.desc(), Chart.created_at.desc())
    )
    return list(result.scalars().all())


async def latest_chart(db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID):
    return await db.scalar(
        select(Chart)
        .where(
            Chart.patient_id == patient_id,
            Chart.owner_id == owner_id,
            Chart.deleted_at.is_(None),
        )
        .order_by(Chart.chart_date.desc(), Chart.created_at.desc())
        .limit(1)
    )


async def record_no_taken(
    db: AsyncSession, owner_id: uuid.UUID, record_no: str, exclude_id=None
) -> bool:
    stmt = select(func.count()).select_from(Patient).where(
        Patient.owner_id == owner_id,
        Patient.record_no == record_no,
        Patient.deleted_at.is_(None),
    )
    if exclude_id is not None:
        stmt = stmt.where(Patient.id != exclude_id)
    return int((await db.execute(stmt)).scalar_one()) > 0
