"""Merged-view CRUD under a patient.

Active views only: conflict copies are inactive backups (visible via
sync, never editable here) and answer 404 like missing rows, as do
cross-owner patients/views. Writes require the patient edit lease
(same contract as charts) and honour the optimistic-lock version.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import record_event, safe_audit, summarize
from app.db import get_db
from app.edit_lock import assert_lock_holder
from app.merged_views import (
    MergedViewError,
    active_merged_views,
    check_mutual_exclusion,
    check_source_charts,
    diff_merged_view_states,
    lock_patient_row,
    merged_view_state,
    normalize_resolutions,
    normalize_source_ids,
)
from app.models import MergedView
from app.role_guard import require_workbench_user
from app.routers.common import get_owned_patient, not_found, touch
from app.schemas import (
    MergedViewCreatePayload,
    MergedViewDeletePayload,
    MergedViewUpdatePayload,
)
from app.serializers import merged_view_summary
from app.sync_changelog import (
    append_changelog,
    diff_merged_view_fields,
    merged_view_fields,
    serialize_value,
)

router = APIRouter(tags=["merged-views"])


def _http_error(exc: MergedViewError) -> HTTPException:
    detail: dict = {"code": exc.code, "message": exc.message}
    if exc.merged_view_ids:
        detail["merged_view_ids"] = exc.merged_view_ids
    if exc.source_ids:
        detail["source_ids"] = exc.source_ids
    return HTTPException(status_code=exc.status_code, detail=detail)


async def _get_active_view(
    db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID, view_id: uuid.UUID
) -> MergedView:
    view = await db.scalar(
        select(MergedView).where(
            MergedView.id == view_id,
            MergedView.owner_id == owner_id,
            MergedView.patient_id == patient_id,
            MergedView.deleted_at.is_(None),
            MergedView.conflict_of_id.is_(None),
        )
    )
    if view is None:
        raise not_found()
    return view


def _check_expected_version(view: MergedView, expected_version) -> None:
    if expected_version is not None and expected_version != int(view.version or 1):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "VERSION_CONFLICT",
                "message": "合并视图已被其他设备修改",
                "version": int(view.version or 1),
                "updated_at": view.updated_at.isoformat(),
            },
        )


@router.get("/api/patients/{patient_id}/merged-views")
async def list_merged_views(
    patient_id: uuid.UUID,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_patient(db, user.id, patient_id)
    views = await active_merged_views(db, user.id, patient_id)
    return {"items": [merged_view_summary(v) for v in views]}


@router.post("/api/patients/{patient_id}/merged-views", status_code=201)
async def create_merged_view(
    patient_id: uuid.UUID,
    payload: MergedViewCreatePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await lock_patient_row(db, user.id, patient_id)
    if patient is None:
        raise not_found()
    await assert_lock_holder(db, patient_id, payload.lock_holder_id)
    try:
        source_ids = normalize_source_ids(payload.source_ids)
        resolutions = normalize_resolutions(payload.resolutions, source_ids)
        source_charts = await check_source_charts(db, user.id, patient_id, source_ids)
        await check_mutual_exclusion(db, user.id, patient_id, source_ids)
    except MergedViewError as exc:
        raise _http_error(exc)
    view = MergedView(
        owner_id=user.id,
        patient_id=patient_id,
        source_ids=source_ids,
        display_date=payload.display_date
        or min(chart.chart_date for chart in source_charts),
        strategy=payload.strategy,
        resolutions=resolutions,
        conflict_of_id=None,
    )
    db.add(view)
    await db.flush()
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
    patient.updated_at = datetime.now(timezone.utc)
    async with safe_audit(db):
        await record_event(
            db, owner_id=user.id, user=user, entity_type="merged_view",
            entity_id=view.id, action="merged_view.create",
            patient_id=patient_id,
            summary=summarize("merged_view.create", [], patient.record_no),
            metadata={"source_ids": source_ids, "strategy": view.strategy},
            new_version=int(view.version or 1),
            request=request,
        )
    await db.commit()
    await db.refresh(view)
    return merged_view_summary(view)


@router.get("/api/patients/{patient_id}/merged-views/{view_id}")
async def get_merged_view(
    patient_id: uuid.UUID,
    view_id: uuid.UUID,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    await get_owned_patient(db, user.id, patient_id)
    view = await _get_active_view(db, user.id, patient_id, view_id)
    return merged_view_summary(view)


async def _update_merged_view(patient_id, view_id, payload, request, user, db):
    patient = await lock_patient_row(db, user.id, patient_id)
    if patient is None:
        raise not_found()
    await assert_lock_holder(db, patient_id, payload.lock_holder_id)
    view = await _get_active_view(db, user.id, patient_id, view_id)
    _check_expected_version(view, payload.expected_version)
    fields = payload.model_fields_set
    try:
        source_ids = (
            normalize_source_ids(payload.source_ids)
            if "source_ids" in fields and payload.source_ids is not None
            else [str(s) for s in (view.source_ids or [])]
        )
        if "resolutions" in fields and payload.resolutions is not None:
            resolutions = normalize_resolutions(payload.resolutions, source_ids)
        else:
            # Source replacement without new resolutions: prune entries
            # pointing at removed sources (they fall back to strategy).
            resolutions = {
                key: str(value)
                for key, value in (view.resolutions or {}).items()
                if str(value) in set(source_ids)
            }
        await check_source_charts(db, user.id, patient_id, source_ids)
        await check_mutual_exclusion(
            db, user.id, patient_id, source_ids, exclude_id=view.id
        )
    except MergedViewError as exc:
        raise _http_error(exc)
    before = merged_view_state(view)
    before_sync = merged_view_fields(view)
    base_version = int(view.version or 1)
    view.source_ids = source_ids
    view.resolutions = resolutions
    if "display_date" in fields and payload.display_date is not None:
        view.display_date = payload.display_date
    if "strategy" in fields and payload.strategy is not None:
        view.strategy = payload.strategy
    changed_sync = diff_merged_view_fields(before_sync, merged_view_fields(view))
    if changed_sync:
        await touch(db, view)
        changed_sync["updated_at"] = serialize_value(view.updated_at)
        view.server_seq = await append_changelog(
            db,
            owner_id=user.id,
            entity_type="merged_view",
            entity_id=view.id,
            op="upsert",
            entity_version=int(view.version or 1),
            changed_fields=changed_sync,
            actor_user_id=user.id,
        )
        patient.updated_at = datetime.now(timezone.utc)
        changes = diff_merged_view_states(before, merged_view_state(view))
        async with safe_audit(db):
            await record_event(
                db, owner_id=user.id, user=user, entity_type="merged_view",
                entity_id=view.id, action="merged_view.update",
                patient_id=patient_id, changes=changes,
                summary=summarize("merged_view.update", changes),
                base_version=base_version, new_version=int(view.version or 1),
                request=request,
            )
    await db.commit()
    await db.refresh(view)
    return merged_view_summary(view)


@router.put("/api/patients/{patient_id}/merged-views/{view_id}")
async def put_merged_view(
    patient_id: uuid.UUID,
    view_id: uuid.UUID,
    payload: MergedViewUpdatePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    return await _update_merged_view(patient_id, view_id, payload, request, user, db)


@router.patch("/api/patients/{patient_id}/merged-views/{view_id}")
async def patch_merged_view(
    patient_id: uuid.UUID,
    view_id: uuid.UUID,
    payload: MergedViewUpdatePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    return await _update_merged_view(patient_id, view_id, payload, request, user, db)


@router.delete("/api/patients/{patient_id}/merged-views/{view_id}")
async def delete_merged_view(
    patient_id: uuid.UUID,
    view_id: uuid.UUID,
    request: Request,
    payload: MergedViewDeletePayload | None = None,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    patient = await lock_patient_row(db, user.id, patient_id)
    if patient is None:
        raise not_found()
    await assert_lock_holder(
        db, patient_id, payload.lock_holder_id if payload else None
    )
    view = await _get_active_view(db, user.id, patient_id, view_id)
    _check_expected_version(view, payload.expected_version if payload else None)
    base_version = int(view.version or 1)
    now = datetime.now(timezone.utc)
    view.deleted_at = now
    await touch(db, view)
    view.server_seq = await append_changelog(
        db,
        owner_id=user.id,
        entity_type="merged_view",
        entity_id=view.id,
        op="delete",
        entity_version=int(view.version or 1),
        changed_fields=None,
        actor_user_id=user.id,
    )
    patient.updated_at = now
    async with safe_audit(db):
        await record_event(
            db, owner_id=user.id, user=user, entity_type="merged_view",
            entity_id=view.id, action="merged_view.delete",
            patient_id=patient_id,
            summary=summarize("merged_view.delete", [], patient.record_no),
            metadata={"source_ids": [str(s) for s in (view.source_ids or [])]},
            base_version=base_version, new_version=int(view.version or 1),
            request=request,
        )
    await db.commit()
    return {"deleted": True}
