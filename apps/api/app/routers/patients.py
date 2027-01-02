from __future__ import annotations

import uuid
from datetime import datetime, timezone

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
from app.edit_lock import (
    acquire_lock,
    assert_lock_holder,
    heartbeat_lock,
    lock_body,
    release_lock,
)
from app.merged_views import (
    active_merged_views,
    cascade_delete_patient_merged_views,
    view_source_ids,
)
from app.models import Chart, MergedView, Patient, PatientEditLock
from app.role_guard import require_workbench_user
from app.routers.common import (
    get_owned_patient,
    patient_charts,
    record_no_taken,
    touch,
)
from app.schemas import (
    DeletePayload,
    LockPayload,
    PatientBatchIdsPayload,
    PatientBatchImportPayload,
    PatientPayload,
    PatientUpdatePayload,
)
from app.serializers import patient_detail, patient_summary
from app.sync_changelog import (
    append_changelog,
    chart_fields,
    merged_view_fields,
    diff_patient_fields,
    patient_fields,
    serialize_value,
)

router = APIRouter(prefix="/api/patients", tags=["patients"])


def _escape_like(q: str) -> str:
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("")
async def list_patients(
    q: str = "",
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    user=Depends(require_workbench_user),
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
    user=Depends(require_workbench_user),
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
        phone=(payload.phone or "").strip(),
        id_card=(payload.id_card or "").strip().upper(),
    )
    db.add(patient)
    await db.flush()
    patient.server_seq = await append_changelog(
        db,
        owner_id=user.id,
        entity_type="patient",
        entity_id=patient.id,
        op="upsert",
        entity_version=int(patient.version or 1),
        changed_fields=patient_fields(patient, include_updated_at=True),
        actor_user_id=user.id,
    )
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


async def _owned_patients(db, owner_id, patient_ids):
    unique_ids = list(dict.fromkeys(patient_ids))
    rows = (
        await db.execute(
            select(Patient).where(
                Patient.id.in_(unique_ids),
                Patient.owner_id == owner_id,
                Patient.deleted_at.is_(None),
            )
        )
    ).scalars().all()
    by_id = {row.id: row for row in rows}
    if len(by_id) != len(unique_ids):
        raise HTTPException(status_code=404, detail="部分患者不存在或无权访问")
    return [by_id[patient_id] for patient_id in unique_ids]


def _package_audit_fields(audit_meta, *, mode: str) -> dict:
    if audit_meta is None:
        return {}
    out: dict = {}
    if mode == "export" and audit_meta.export_format:
        out["export_format"] = audit_meta.export_format
    if mode == "import" and audit_meta.import_format:
        out["import_format"] = audit_meta.import_format
    if audit_meta.package_sha256:
        out["package_sha256"] = audit_meta.package_sha256.lower()
    if audit_meta.compressed is not None:
        out["compressed"] = bool(audit_meta.compressed)
    if audit_meta.pii_encrypted is not None:
        out["pii_encrypted"] = bool(audit_meta.pii_encrypted)
    return out


@router.post("/batch-export")
async def batch_export_patients(
    payload: PatientBatchIdsPayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patients = await _owned_patients(db, user.id, payload.patient_ids)
    audit_extra = _package_audit_fields(payload.audit_meta, mode="export")
    exported = []
    for patient in patients:
        charts = list(reversed(await patient_charts(db, user.id, patient.id)))
        # Package-local references so merged_views can point at source
        # charts without exposing database ids; stable under reordering
        # of the charts array (unlike positional indexes).
        export_id_by_chart = {
            str(chart.id): f"c{index}" for index, chart in enumerate(charts)
        }
        merged_views = []
        for view in await active_merged_views(db, user.id, patient.id):
            source_ids = view_source_ids(view)
            if not all(sid in export_id_by_chart for sid in source_ids):
                # Active views always reference live charts of the
                # patient; skip defensively rather than emit a package
                # whose references cannot resolve on import.
                continue
            merged_views.append({
                "source_refs": [export_id_by_chart[sid] for sid in source_ids],
                "display_date": view.display_date.isoformat(),
                "strategy": view.strategy,
                "resolutions": {
                    key: export_id_by_chart[str(value)]
                    for key, value in (view.resolutions or {}).items()
                    if str(value) in export_id_by_chart
                },
            })
        exported.append({
            "record_no": patient.record_no,
            "name": patient.name,
            "gender": patient.gender,
            "birth_date": patient.birth_date,
            "phone": patient.phone or "",
            "id_card": patient.id_card or "",
            "charts": [
                {
                    "export_id": export_id_by_chart[str(chart.id)],
                    "chart_date": chart.chart_date.isoformat(),
                    "data": chart.data or {},
                    "bone_loss_percent": chart.bone_loss_percent,
                    "smoking": chart.smoking or "",
                    "smoking_cigs_per_day": chart.smoking_cigs_per_day,
                    "systemic": chart.systemic or "",
                    "hba1c": chart.hba1c,
                    "visible_items": chart.visible_items,
                }
                for chart in charts
            ],
            "merged_views": merged_views,
        })
        async with safe_audit(db):
            await record_event(
                db, owner_id=user.id, user=user, entity_type="patient",
                entity_id=patient.id, action="patient.export",
                patient_id=patient.id,
                summary=f"患者 {patient.record_no} 批量导出（含 {len(charts)} 张检查表）",
                metadata={
                    "chart_count": len(charts),
                    "merged_view_count": len(merged_views),
                    "batch_size": len(patients),
                    **audit_extra,
                },
                request=request,
            )
    await db.commit()
    return {
        "format": "perio-chart-patient-export",
        "schema_version": 4,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "patients": exported,
    }


def _validate_import_package(package) -> None:
    """Pre-validate merged-view references for the whole package.

    Any bad reference (duplicate/missing export_id, dangling
    source_refs, <2 sources after de-duplication, same source in two
    views, resolution outside its sources) blocks the entire import
    before anything is written -- merged relationships are never
    silently dropped. v1 packages carry no merged_views and pass.
    """
    for item in package.patients:
        export_ids = [c.export_id for c in item.charts if c.export_id]
        if len(export_ids) != len(set(export_ids)):
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "IMPORT_PACKAGE_INVALID",
                    "message": f"患者 {item.record_no} 的导出包中 export_id 重复",
                },
            )
        known = set(export_ids)
        used_refs: set[str] = set()
        for view in item.merged_views:
            refs = list(dict.fromkeys(view.source_refs))
            if len(refs) < 2 or not set(refs) <= known:
                raise HTTPException(
                    status_code=422,
                    detail={
                        "code": "IMPORT_PACKAGE_INVALID",
                        "message": (
                            f"患者 {item.record_no} 的合并视图引用了不存在的"
                            "源检查表或源不足 2 张"
                        ),
                    },
                )
            if used_refs & set(refs):
                raise HTTPException(
                    status_code=422,
                    detail={
                        "code": "IMPORT_PACKAGE_INVALID",
                        "message": (
                            f"患者 {item.record_no} 的合并视图存在同源占用冲突"
                        ),
                    },
                )
            used_refs |= set(refs)
            if not set(view.resolutions.values()) <= set(refs):
                raise HTTPException(
                    status_code=422,
                    detail={
                        "code": "IMPORT_PACKAGE_INVALID",
                        "message": (
                            f"患者 {item.record_no} 的合并视图冲突裁决"
                            "引用了源之外的检查表"
                        ),
                    },
                )


@router.post("/batch-import")
async def batch_import_patients(
    payload: PatientBatchImportPayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    _validate_import_package(payload.package)
    audit_extra = _package_audit_fields(payload.audit_meta, mode="import")
    result = {"imported": 0, "overwritten": 0, "renamed": 0, "skipped": 0,
              "charts": 0, "merged_views": 0, "details": []}
    for item in payload.package.patients:
        record_no = item.record_no.strip()
        existing = await db.scalar(
            select(Patient).where(
                Patient.owner_id == user.id,
                Patient.record_no == record_no,
                Patient.deleted_at.is_(None),
            )
        )
        status = "imported"
        patient = existing
        if existing is not None:
            if payload.conflict_strategy == "skip":
                result["skipped"] += 1
                result["details"].append({
                    "record_no": record_no, "status": "skipped",
                    "message": "病历号已存在，已跳过",
                })
                continue
            if payload.conflict_strategy == "rename":
                base = record_no[:58]
                candidate = f"{base}-导入"
                seq = 2
                while await record_no_taken(db, user.id, candidate):
                    candidate = f"{base}-导入{seq}"
                    seq += 1
                record_no = candidate
                patient = None
                status = "renamed"
            else:
                # Overwriting a patient another session is editing is refused.
                await assert_lock_holder(db, existing.id, payload.lock_holder_id)
                status = "overwritten"
        if patient is None:
            patient = Patient(owner_id=user.id, record_no=record_no)
            db.add(patient)
        else:
            # Overwrite keeps the patient identity; old charts are soft-deleted
            # after snapshots so the replacement remains auditable/recoverable.
            old_charts = await patient_charts(db, user.id, patient.id)
            async with safe_audit(db):
                await flush_patient_buffers(db, patient.id, user=user, request=request)
                for old_chart in old_charts:
                    await save_snapshot(db, chart=old_chart, user=user, reason="pre_overwrite")
            now = datetime.now(timezone.utc)
            await cascade_delete_patient_merged_views(
                db, owner_id=user.id, user=user, patient_id=patient.id,
                now=now, actor_user_id=user.id,
                audit_metadata={"cascaded_from_import_overwrite": str(patient.id)},
                request=request,
            )
            for old_chart in old_charts:
                old_chart.deleted_at = now
                await touch(db, old_chart)
                old_chart.server_seq = await append_changelog(
                    db,
                    owner_id=user.id,
                    entity_type="chart",
                    entity_id=old_chart.id,
                    op="delete",
                    entity_version=int(old_chart.version or 1),
                    changed_fields=None,
                    actor_user_id=user.id,
                )
        patient.name = item.name.strip()
        patient.gender = item.gender
        patient.birth_date = item.birth_date
        patient.phone = (item.phone or "").strip()
        patient.id_card = (item.id_card or "").strip().upper()
        await db.flush()
        if existing is not None and status == "overwritten":
            await touch(db, patient)
        patient.server_seq = await append_changelog(
            db,
            owner_id=user.id,
            entity_type="patient",
            entity_id=patient.id,
            op="upsert",
            entity_version=int(patient.version or 1),
            changed_fields=patient_fields(patient, include_updated_at=True),
            actor_user_id=user.id,
        )
        new_charts: list[Chart] = []
        for exported_chart in item.charts:
            new_chart = Chart(
                owner_id=user.id,
                patient_id=patient.id,
                chart_date=exported_chart.chart_date,
                data=exported_chart.data or {},
                bone_loss_percent=exported_chart.bone_loss_percent,
                smoking=exported_chart.smoking,
                smoking_cigs_per_day=exported_chart.smoking_cigs_per_day,
                systemic=exported_chart.systemic,
                hba1c=exported_chart.hba1c,
                visible_items=exported_chart.visible_items,
            )
            db.add(new_chart)
            new_charts.append(new_chart)
        if new_charts:
            await db.flush()
            for new_chart in new_charts:
                new_chart.server_seq = await append_changelog(
                    db,
                    owner_id=user.id,
                    entity_type="chart",
                    entity_id=new_chart.id,
                    op="upsert",
                    entity_version=int(new_chart.version or 1),
                    changed_fields=chart_fields(new_chart, include_updated_at=True),
                    actor_user_id=user.id,
                )
        # Remap package-local export_id references onto the fresh
        # chart ids; merged views always get fresh ids too, so a
        # repeated import can never collide with existing views.
        new_id_by_export_id = {
            exported_chart.export_id: str(new_chart.id)
            for exported_chart, new_chart in zip(item.charts, new_charts)
            if exported_chart.export_id
        }
        new_views: list[MergedView] = []
        for exported_view in item.merged_views:
            source_refs = list(dict.fromkeys(exported_view.source_refs))
            view = MergedView(
                owner_id=user.id,
                patient_id=patient.id,
                source_ids=[new_id_by_export_id[ref] for ref in source_refs],
                display_date=exported_view.display_date,
                strategy=exported_view.strategy,
                resolutions={
                    key: new_id_by_export_id[ref]
                    for key, ref in exported_view.resolutions.items()
                },
                conflict_of_id=None,
            )
            db.add(view)
            new_views.append(view)
        if new_views:
            await db.flush()
            for view in new_views:
                view.server_seq = await append_changelog(
                    db,
                    owner_id=user.id,
                    entity_type="merged_view",
                    entity_id=view.id,
                    op="upsert",
                    entity_version=int(view.version or 1),
                    changed_fields=merged_view_fields(view, include_updated_at=True),
                    actor_user_id=user.id,
                )
            async with safe_audit(db):
                for view in new_views:
                    await record_event(
                        db, owner_id=user.id, user=user,
                        entity_type="merged_view", entity_id=view.id,
                        action="merged_view.create", patient_id=patient.id,
                        summary=f"患者 {record_no} 批量导入合并视图",
                        metadata={"source": "batch_import"},
                        new_version=int(view.version or 1),
                        request=request,
                    )
        await db.flush()
        result[status] += 1
        result["charts"] += len(item.charts)
        result["merged_views"] += len(new_views)
        result["details"].append({
            "record_no": item.record_no,
            "status": status,
            "saved_record_no": record_no,
            "charts": len(item.charts),
            "merged_views": len(new_views),
        })
        async with safe_audit(db):
            await record_event(
                db, owner_id=user.id, user=user, entity_type="patient",
                entity_id=patient.id, action="patient.import",
                patient_id=patient.id,
                summary=f"患者 {record_no} 批量导入（{status}，{len(item.charts)} 张检查表）",
                metadata={"status": status, "chart_count": len(item.charts),
                          "merged_view_count": len(new_views),
                          "conflict_strategy": payload.conflict_strategy,
                          **audit_extra},
                request=request,
            )
    await db.commit()
    return result


@router.post("/batch-delete")
async def batch_delete_patients(
    payload: PatientBatchIdsPayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patients = await _owned_patients(db, user.id, payload.patient_ids)
    for patient in patients:
        await assert_lock_holder(db, patient.id, payload.lock_holder_id)
    now = datetime.now(timezone.utc)
    chart_total = 0
    for patient in patients:
        lock_row = await db.get(PatientEditLock, patient.id)
        if lock_row is not None:
            await db.delete(lock_row)
        charts = await patient_charts(db, user.id, patient.id)
        chart_total += len(charts)
        async with safe_audit(db):
            await flush_patient_buffers(db, patient.id, user=user, request=request)
            for chart in charts:
                await save_snapshot(db, chart=chart, user=user, reason="pre_delete")
        patient.deleted_at = now
        await touch(db, patient)
        patient.server_seq = await append_changelog(
            db,
            owner_id=user.id,
            entity_type="patient",
            entity_id=patient.id,
            op="delete",
            entity_version=int(patient.version or 1),
            changed_fields=None,
            actor_user_id=user.id,
        )
        deleted_views = await cascade_delete_patient_merged_views(
            db, owner_id=user.id, user=user, patient_id=patient.id,
            now=now, actor_user_id=user.id,
            audit_metadata={"cascaded_from_patient": str(patient.id)},
            request=request,
        )
        for chart in charts:
            chart.deleted_at = now
            await touch(db, chart)
            chart.server_seq = await append_changelog(
                db,
                owner_id=user.id,
                entity_type="chart",
                entity_id=chart.id,
                op="delete",
                entity_version=int(chart.version or 1),
                changed_fields=None,
                actor_user_id=user.id,
            )
        async with safe_audit(db):
            await record_event(
                db, owner_id=user.id, user=user, entity_type="patient",
                entity_id=patient.id, action="patient.delete",
                patient_id=patient.id,
                summary=summarize("patient.delete", [], patient.record_no),
                metadata={
                    "chart_count": len(charts),
                    "merged_view_count": len(deleted_views),
                    "batch_size": len(patients),
                },
                request=request,
            )
    await db.commit()
    return {"deleted": len(patients), "charts": chart_total}


@router.get("/{patient_id}")
async def get_patient(
    patient_id: uuid.UUID,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    return patient_detail(patient, await patient_charts(db, user.id, patient_id))


@router.put("/{patient_id}")
async def update_patient(
    patient_id: uuid.UUID,
    payload: PatientUpdatePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    await assert_lock_holder(db, patient_id, payload.lock_holder_id)
    if (
        payload.expected_version is not None
        and payload.expected_version != int(patient.version or 1)
    ):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "VERSION_CONFLICT",
                "message": "患者信息已被其他设备修改",
                "version": int(patient.version or 1),
                "updated_at": patient.updated_at.isoformat(),
            },
        )
    before = patient_state(patient)
    before_sync = patient_fields(patient)
    base_version = int(patient.version or 1)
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
    if "phone" in fields and payload.phone is not None:
        patient.phone = payload.phone.strip()
    if "id_card" in fields and payload.id_card is not None:
        patient.id_card = payload.id_card.strip().upper()
    changed_sync = diff_patient_fields(before_sync, patient_fields(patient))
    if changed_sync:
        await touch(db, patient)
        changed_sync["updated_at"] = serialize_value(patient.updated_at)
        patient.server_seq = await append_changelog(
            db,
            owner_id=user.id,
            entity_type="patient",
            entity_id=patient.id,
            op="upsert",
            entity_version=int(patient.version or 1),
            changed_fields=changed_sync,
            actor_user_id=user.id,
        )
    changes = diff_patient(before, patient_state(patient))
    if changes:
        async with safe_audit(db):
            await record_event(
                db, owner_id=user.id, user=user, entity_type="patient",
                entity_id=patient.id, action="patient.update",
                patient_id=patient.id, changes=changes,
                summary=summarize("patient.update", changes, patient.record_no),
                base_version=base_version, new_version=int(patient.version or 1),
                request=request,
            )
    await db.commit()
    await db.refresh(patient)
    return patient_detail(patient, await patient_charts(db, user.id, patient_id))


@router.delete("/{patient_id}")
async def delete_patient(
    patient_id: uuid.UUID,
    request: Request,
    payload: DeletePayload | None = None,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    await assert_lock_holder(
        db, patient_id, payload.lock_holder_id if payload else None
    )
    lock_row = await db.get(PatientEditLock, patient_id)
    if lock_row is not None:
        await db.delete(lock_row)
    charts_before = await patient_charts(db, user.id, patient_id)
    async with safe_audit(db):
        await flush_patient_buffers(db, patient_id, user=user, request=request)
        for chart in charts_before:
            await save_snapshot(db, chart=chart, user=user, reason="pre_delete")
    now = datetime.now(timezone.utc)
    patient.deleted_at = now
    await touch(db, patient)
    patient.server_seq = await append_changelog(
        db,
        owner_id=user.id,
        entity_type="patient",
        entity_id=patient.id,
        op="delete",
        entity_version=int(patient.version or 1),
        changed_fields=None,
        actor_user_id=user.id,
    )
    deleted_views = await cascade_delete_patient_merged_views(
        db, owner_id=user.id, user=user, patient_id=patient_id,
        now=now, actor_user_id=user.id,
        audit_metadata={"cascaded_from_patient": str(patient_id)},
        request=request,
    )
    charts = await patient_charts(db, user.id, patient_id)
    for chart in charts:
        chart.deleted_at = now
        await touch(db, chart)
        chart.server_seq = await append_changelog(
            db,
            owner_id=user.id,
            entity_type="chart",
            entity_id=chart.id,
            op="delete",
            entity_version=int(chart.version or 1),
            changed_fields=None,
            actor_user_id=user.id,
        )
    async with safe_audit(db):
        await record_event(
            db, owner_id=user.id, user=user, entity_type="patient",
            entity_id=patient.id, action="patient.delete",
            patient_id=patient.id,
            summary=summarize("patient.delete", [], patient.record_no),
            metadata={"chart_count": len(charts), "merged_view_count": len(deleted_views)},
            request=request,
        )
    await db.commit()
    return {"deleted": True}


# ---- patient edit lease -------------------------------------------------
# Opening a patient acquires the lease (click = enter editing); another
# live session makes the opener read-only with a takeover action.

@router.post("/{patient_id}/lock")
async def acquire_patient_lock(
    patient_id: uuid.UUID,
    payload: LockPayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    lock, took_over, forced = await acquire_lock(
        db, patient=patient, user=user, holder_id=payload.holder_id,
        request=request, force=payload.force,
    )
    return lock_body(lock, took_over=took_over, forced=forced)


@router.post("/{patient_id}/lock/heartbeat")
async def heartbeat_patient_lock(
    patient_id: uuid.UUID,
    payload: LockPayload,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_patient(db, user.id, patient_id)
    lock = await heartbeat_lock(db, patient_id=patient_id, holder_id=payload.holder_id)
    return lock_body(lock)


@router.post("/{patient_id}/lock/release")
async def release_patient_lock(
    patient_id: uuid.UUID,
    payload: LockPayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_patient(db, user.id, patient_id)
    await release_lock(
        db, patient_id=patient_id, holder_id=payload.holder_id, user=user, request=request
    )
    return {"locked": False}
