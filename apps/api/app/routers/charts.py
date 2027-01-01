from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import (
    buffer_chart_edit,
    chart_state,
    diff_chart_states,
    flush_chart_buffers,
    record_event,
    safe_audit,
    save_snapshot,
    summarize,
)
from app.audit_dsl_patch import build_chart_dsl_patch
from app.db import get_db
from app.edit_lock import assert_lock_holder
from app.merged_views import lock_patient_row, views_using_chart
from app.models import Chart
from app.role_guard import require_workbench_user
from app.routers.common import get_owned_chart, get_owned_patient, latest_chart, touch
from app.schemas import (
    ChartCreatePayload,
    ChartUpdatePayload,
    DeletePayload,
    apply_inherited_tooth_types,
    preserve_optional_metric_fields,
    smoking_tier_from_cigs,
)
from app.serializers import chart_detail
from app.sync_changelog import (
    append_changelog,
    chart_fields,
    diff_chart_fields,
    serialize_value,
)

router = APIRouter(tags=["charts"])


@router.post("/api/patients/{patient_id}/charts", status_code=201)
async def create_chart(
    patient_id: uuid.UUID,
    payload: ChartCreatePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await get_owned_patient(db, user.id, patient_id)
    await assert_lock_holder(db, patient_id, payload.lock_holder_id)
    data = payload.data or {}
    if payload.copy_from_chart_id is not None:
        source = await get_owned_chart(db, user.id, payload.copy_from_chart_id)
        if source.patient_id == patient_id:
            data = source.data or {}
    latest = await latest_chart(db, user.id, patient_id)
    if payload.copy_from_chart_id is None and payload.inherit_tooth_types and latest is not None:
        data = apply_inherited_tooth_types(data, latest.data)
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
            else (
                payload.smoking
                if "smoking_cigs_per_day" in fields and payload.smoking_cigs_per_day is not None and payload.smoking is not None
                else (latest.smoking if latest else "")
            )
        ),
        smoking_cigs_per_day=(
            payload.smoking_cigs_per_day
            if "smoking_cigs_per_day" in fields
            else (
                None
                if "smoking" in fields and payload.smoking == "none"
                else (latest.smoking_cigs_per_day if latest and "smoking" not in fields else None)
            )
        ),
        systemic=(
            payload.systemic
            if "systemic" in fields and payload.systemic is not None
            else (
                payload.systemic
                if "hba1c" in fields and payload.hba1c is not None and payload.systemic is not None
                else (latest.systemic if latest else "")
            )
        ),
        hba1c=(
            payload.hba1c
            if "hba1c" in fields
            else (
                None
                if "systemic" in fields and payload.systemic == "none"
                else (latest.hba1c if latest and "systemic" not in fields else None)
            )
        ),
        visible_items=payload.visible_items if "visible_items" in fields else None,
    )
    db.add(chart)
    await db.flush()
    chart.server_seq = await append_changelog(
        db,
        owner_id=user.id,
        entity_type="chart",
        entity_id=chart.id,
        op="upsert",
        entity_version=int(chart.version or 1),
        changed_fields=chart_fields(chart, include_updated_at=True),
        actor_user_id=user.id,
    )
    patient.updated_at = datetime.now(timezone.utc)
    async with safe_audit(db):
        snap = await save_snapshot(db, chart=chart, user=user, reason="create")
        await record_event(
            db, owner_id=user.id, user=user, entity_type="chart",
            entity_id=chart.id, action="chart.create",
            patient_id=patient_id, chart_id=chart.id,
            summary=summarize("chart.create", [], patient.record_no),
            metadata={"source": payload.audit_source} if payload.audit_source else {},
            new_version=int(chart.version or 1), snapshot_id=snap.id,
            request=request,
        )
    await db.commit()
    await db.refresh(chart)
    return chart_detail(chart, patient)


@router.get("/api/charts/{chart_id}")
async def get_chart(
    chart_id: uuid.UUID,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    chart = await get_owned_chart(db, user.id, chart_id)
    patient = await get_owned_patient(db, user.id, chart.patient_id)
    return chart_detail(chart, patient)


@router.put("/api/charts/{chart_id}")
async def update_chart(
    chart_id: uuid.UUID,
    payload: ChartUpdatePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    chart = await get_owned_chart(db, user.id, chart_id)
    patient = await get_owned_patient(db, user.id, chart.patient_id)
    await assert_lock_holder(db, chart.patient_id, payload.lock_holder_id)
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
    before = chart_state(chart)
    before_sync = chart_fields(chart)
    base_version = int(chart.version or 1)
    fields = payload.model_fields_set
    if "chart_date" in fields and payload.chart_date is not None:
        chart.chart_date = payload.chart_date
    if "data" in fields and payload.data is not None:
        chart.data = preserve_optional_metric_fields(chart.data, payload.data)
    if "bone_loss_percent" in fields:
        chart.bone_loss_percent = payload.bone_loss_percent
    if "smoking" in fields and payload.smoking is not None:
        chart.smoking = payload.smoking
        if "smoking_cigs_per_day" not in fields and (
            payload.smoking in ("", "none")
            or (
                chart.smoking_cigs_per_day is not None
                and smoking_tier_from_cigs(chart.smoking_cigs_per_day) != payload.smoking
            )
        ):
            chart.smoking_cigs_per_day = None
    elif (
        "smoking_cigs_per_day" in fields
        and payload.smoking_cigs_per_day is not None
        and payload.smoking is not None
    ):
        chart.smoking = payload.smoking
    if "smoking_cigs_per_day" in fields:
        chart.smoking_cigs_per_day = payload.smoking_cigs_per_day
    if "systemic" in fields and payload.systemic is not None:
        chart.systemic = payload.systemic
        if payload.systemic == "none" and "hba1c" not in fields:
            chart.hba1c = None
    elif "hba1c" in fields and payload.hba1c is not None and payload.systemic is not None:
        chart.systemic = payload.systemic
    if "hba1c" in fields:
        chart.hba1c = payload.hba1c
    if "visible_items" in fields:
        chart.visible_items = payload.visible_items
    changed_sync = diff_chart_fields(before_sync, chart_fields(chart))
    if changed_sync:
        await touch(db, chart)
        changed_sync["updated_at"] = serialize_value(chart.updated_at)
        chart.server_seq = await append_changelog(
            db,
            owner_id=user.id,
            entity_type="chart",
            entity_id=chart.id,
            op="upsert",
            entity_version=int(chart.version or 1),
            changed_fields=changed_sync,
            actor_user_id=user.id,
        )
        patient.updated_at = datetime.now(timezone.utc)
    after = chart_state(chart)
    async with safe_audit(db):
        if payload.force_overwrite:
            await flush_chart_buffers(db, chart_id, user=user, request=request)
            # Snapshot the pre-overwrite server state for recovery.
            snap = await save_snapshot(
                db, chart=chart, user=user, reason="pre_overwrite", state=before
            )
            changes = diff_chart_states(before, after)
            await record_event(
                db, owner_id=user.id, user=user, entity_type="chart",
                entity_id=chart.id, action="chart.force_overwrite",
                patient_id=chart.patient_id, chart_id=chart.id,
                changes=changes,
                summary=summarize("chart.force_overwrite", changes),
                metadata=build_chart_dsl_patch(before, after),
                base_version=base_version, new_version=int(chart.version or 1),
                snapshot_id=snap.id, request=request,
            )
        elif payload.audit_source in ("dsl", "llm_dsl", "voice_dsl"):
            await flush_chart_buffers(db, chart_id, user=user, request=request)
            changes = diff_chart_states(before, after)
            if changes:
                snap = await save_snapshot(
                    db, chart=chart, user=user, reason="pre_dsl", state=before
                )
                inferred_source = (
                    "llm"
                    if payload.audit_source == "llm_dsl"
                    else ("voice" if payload.audit_source == "voice_dsl" else "manual")
                )
                dsl_meta = payload.dsl_meta
                meta: dict = {
                    "source": payload.audit_source,
                    "dsl_version": dsl_meta.dsl_version if dsl_meta else 2,
                    "dsl_source": dsl_meta.dsl_source if dsl_meta else inferred_source,
                }
                if dsl_meta and dsl_meta.patch_count is not None:
                    meta["patch_count"] = dsl_meta.patch_count
                if dsl_meta and dsl_meta.dsl_sha256:
                    meta["dsl_sha256"] = dsl_meta.dsl_sha256.lower()
                if dsl_meta and dsl_meta.extensions_used is not None:
                    meta["extensions_used"] = [
                        {
                            "id": item.id,
                            "version": item.version,
                            "impact": item.impact,
                            "patch_count": item.patch_count,
                            **(
                                {"package_sha256": item.package_sha256.lower()}
                                if item.package_sha256
                                else {}
                            ),
                        }
                        for item in dsl_meta.extensions_used
                    ]
                if dsl_meta and dsl_meta.synthetic_data is not None:
                    meta["synthetic_data"] = bool(dsl_meta.synthetic_data)
                meta.update(build_chart_dsl_patch(before, after))
                if len(changes) > 200:
                    meta["truncated"] = True
                await record_event(
                    db, owner_id=user.id, user=user, entity_type="chart",
                    entity_id=chart.id, action="chart.dsl_apply",
                    patient_id=chart.patient_id, chart_id=chart.id,
                    changes=changes,
                    summary=summarize("chart.dsl_apply", changes),
                    metadata=meta,
                    base_version=base_version, new_version=int(chart.version or 1),
                    snapshot_id=snap.id, request=request,
                )
        else:
            await buffer_chart_edit(
                db, chart=chart, user=user, before=before, after=after,
                base_version=base_version, source=payload.audit_source,
                request=request,
            )
    await db.commit()
    await db.refresh(chart)
    return chart_detail(chart, patient)


@router.delete("/api/charts/{chart_id}")
async def delete_chart(
    chart_id: uuid.UUID,
    request: Request,
    payload: DeletePayload | None = None,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    chart = await get_owned_chart(db, user.id, chart_id)
    patient = await get_owned_patient(db, user.id, chart.patient_id)
    await assert_lock_holder(
        db, chart.patient_id, payload.lock_holder_id if payload else None
    )
    # A source chart of an active merged view cannot be deleted online;
    # release/delete the merged view first. (Offline sync deletes win
    # instead and demote the view to a conflict copy.) Lock the patient
    # row so a concurrent merged-view create cannot slip in between.
    await lock_patient_row(db, user.id, chart.patient_id)
    blocking = await views_using_chart(db, user.id, chart.patient_id, chart_id)
    if blocking:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "CHART_IN_MERGED_VIEW",
                "message": "该检查表是合并视图的源检查表，请先解除或删除合并视图",
                "merged_view_ids": [str(v.id) for v in blocking],
            },
        )
    snap = None
    async with safe_audit(db):
        await flush_chart_buffers(db, chart_id, user=user, request=request)
        snap = await save_snapshot(db, chart=chart, user=user, reason="pre_delete")
    now = datetime.now(timezone.utc)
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
    patient.updated_at = now
    async with safe_audit(db):
        await record_event(
            db, owner_id=user.id, user=user, entity_type="chart",
            entity_id=chart.id, action="chart.delete",
            patient_id=chart.patient_id, chart_id=chart.id,
            summary=summarize("chart.delete", [], patient.record_no),
            snapshot_id=snap.id if snap else None,
            request=request,
        )
    await db.commit()
    return {"deleted": True}
