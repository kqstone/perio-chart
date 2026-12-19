from __future__ import annotations

import uuid
from datetime import datetime, timezone

from account_kit.deps import get_current_user
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import (
    diff_patient,
    flush_patient_buffers,
    patient_state,
    record_event,
    safe_audit,
    save_snapshot,
    summarize,
)
from app.db import get_db
from app.models import Chart, Patient
from app.routers.common import (
    get_owned_patient,
    patient_charts,
    record_no_taken,
    touch,
)
from app.schemas import PatientPayload, PatientUpdatePayload
from app.serializers import patient_detail, patient_summary

router = APIRouter(prefix="/api/patients", tags=["patients"])


def _escape_like(q: str) -> str:
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("")
async def list_patients(
    q: str = "",
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    conditions = [Patient.owner_id == user.id, Patient.deleted_at.is_(None)]
    query = q.strip()
    if query:
        like = f"%{_escape_like(query)}%"
        conditions.append(
            or_(
                Patient.name.ilike(like, escape="\\"),
                Patient.record_no.ilike(like, escape="\\"),
            )
        )
    total = int(
        (await db.execute(select(func.count()).select_from(Patient).where(*conditions))).scalar_one()
    )
    chart_agg = (
        select(
            Chart.patient_id.label("patient_id"),
            func.count(Chart.id).label("chart_count"),
            func.max(Chart.chart_date).label("last_chart_date"),
            func.max(Chart.updated_at).label("last_chart_updated"),
        )
        .where(Chart.owner_id == user.id, Chart.deleted_at.is_(None))
        .group_by(Chart.patient_id)
        .subquery()
    )
    rows = (
        await db.execute(
            select(Patient, chart_agg.c.chart_count, chart_agg.c.last_chart_date)
            .outerjoin(chart_agg, chart_agg.c.patient_id == Patient.id)
            .where(*conditions)
            .order_by(
                func.coalesce(chart_agg.c.last_chart_updated, Patient.updated_at).desc(),
                Patient.created_at.desc(),
            )
            .limit(limit)
            .offset(offset)
        )
    ).all()
    items = [
        patient_summary(patient, chart_count or 0, last_chart_date)
        for patient, chart_count, last_chart_date in rows
    ]
    return {"items": items, "total": total, "hasMore": offset + len(items) < total}


@router.post("", status_code=201)
async def create_patient(
    payload: PatientPayload,
    request: Request,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="患者姓名不能为空")
    record_no = payload.record_no.strip()
    if not record_no:
        count = int(
            (
                await db.execute(
                    select(func.count()).select_from(Patient).where(Patient.owner_id == user.id)
                )
            ).scalar_one()
        )
        record_no = f"P{datetime.now(timezone.utc):%Y%m%d}-{count + 1:03d}"
        while await record_no_taken(db, user.id, record_no):
            count += 1
            record_no = f"P{datetime.now(timezone.utc):%Y%m%d}-{count + 1:03d}"
    elif await record_no_taken(db, user.id, record_no):
        raise HTTPException(
            status_code=409,
            detail={"code": "RECORD_NO_TAKEN", "message": f'病历号 "{record_no}" 已存在'},
        )
    patient = Patient(
        owner_id=user.id,
        record_no=record_no,
        name=name,
        gender=payload.gender,
        birth_date=payload.birth_date,
    )
    db.add(patient)
    await db.flush()
    async with safe_audit(db):
        await record_event(
            db, owner_id=user.id, user=user, entity_type="patient",
            entity_id=patient.id, action="patient.create",
            patient_id=patient.id,
            summary=summarize("patient.create", [], patient.record_no),
            request=request,
        )
    await db.commit()
    await db.refresh(patient)
    return patient_detail(patient, [])


@router.get("/{patient_id}")
async def get_patient(
    patient_id: uuid.UUID,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    return patient_detail(patient, await patient_charts(db, user.id, patient_id))


@router.put("/{patient_id}")
async def update_patient(
    patient_id: uuid.UUID,
    payload: PatientUpdatePayload,
    request: Request,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    before = patient_state(patient)
    fields = payload.model_fields_set
    if "name" in fields:
        name = (payload.name or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="患者姓名不能为空")
        patient.name = name
    if "record_no" in fields:
        record_no = (payload.record_no or "").strip()
        if not record_no:
            raise HTTPException(status_code=400, detail="病历号不能为空")
        if record_no != patient.record_no and await record_no_taken(
            db, user.id, record_no, exclude_id=patient.id
        ):
            raise HTTPException(
            status_code=409,
            detail={"code": "RECORD_NO_TAKEN", "message": f'病历号 "{record_no}" 已存在'},
        )
        patient.record_no = record_no
    if "gender" in fields and payload.gender is not None:
        patient.gender = payload.gender
    if "birth_date" in fields and payload.birth_date is not None:
        patient.birth_date = payload.birth_date
    await touch(db, patient)
    changes = diff_patient(before, patient_state(patient))
    if changes:
        async with safe_audit(db):
            await record_event(
                db, owner_id=user.id, user=user, entity_type="patient",
                entity_id=patient.id, action="patient.update",
                patient_id=patient.id, changes=changes,
                summary=summarize("patient.update", changes, patient.record_no),
                request=request,
            )
    await db.commit()
    await db.refresh(patient)
    return patient_detail(patient, await patient_charts(db, user.id, patient_id))


@router.delete("/{patient_id}")
async def delete_patient(
    patient_id: uuid.UUID,
    request: Request,
    user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    charts_before = await patient_charts(db, user.id, patient_id)
    async with safe_audit(db):
        await flush_patient_buffers(db, patient_id, user=user, request=request)
        for chart in charts_before:
            await save_snapshot(db, chart=chart, user=user, reason="pre_delete")
    now = datetime.now(timezone.utc)
    patient.deleted_at = now
    await touch(db, patient)
    charts = await patient_charts(db, user.id, patient_id)
    for chart in charts:
        chart.deleted_at = now
        await touch(db, chart)
    async with safe_audit(db):
        await record_event(
            db, owner_id=user.id, user=user, entity_type="patient",
            entity_id=patient.id, action="patient.delete",
            patient_id=patient.id,
            summary=summarize("patient.delete", [], patient.record_no),
            metadata={"chart_count": len(charts)},
            request=request,
        )
    await db.commit()
    return {"deleted": True}
