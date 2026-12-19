from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from account_kit.deps import get_current_user
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import Chart
from app.routers.common import get_owned_chart, get_owned_patient, latest_chart, touch
from app.schemas import ChartCreatePayload, ChartUpdatePayload
from app.serializers import chart_detail

router = APIRouter(tags=["charts"])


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
