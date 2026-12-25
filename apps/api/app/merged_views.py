"""Merged-view domain rules shared by REST, sync and batch import/export.

A merged view is only a persisted rule (ordered source chart ids +
display date + strategy + per-conflict resolutions); derived
measurements are never stored. Active views (``conflict_of_id IS
NULL`` and not soft-deleted) obey same-source mutual exclusion within
one patient: a source chart belongs to at most one active view.
Conflict copies (``conflict_of_id`` set) are inactive backups and are
excluded from exclusion checks, active lists and patient export.
"""

from __future__ import annotations

import copy
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import record_event, safe_audit, summarize
from app.models import Chart, MergedView, Patient
from app.sync_changelog import append_changelog, merged_view_fields

STRATEGIES = ("worst", "latest", "earliest")
MAX_SOURCE_IDS = 1000
MAX_RESOLUTIONS = 5000
MAX_RESOLUTION_KEY_LEN = 128


class MergedViewError(Exception):
    """Domain rejection with a stable code; REST maps it to HTTP,
    sync maps it to a rejected/conflict-resolved mutation result."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status_code: int = 400,
        merged_view_ids: Optional[list[str]] = None,
        source_ids: Optional[list[str]] = None,
    ):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.merged_view_ids = merged_view_ids or []
        self.source_ids = source_ids or []


def normalize_source_ids(raw: Any) -> list[str]:
    """Ordered, de-duplicated source chart UUID strings (>= 2)."""
    if not isinstance(raw, (list, tuple)):
        raise MergedViewError(
            "MERGED_VIEW_SOURCE_INVALID", "source_ids 必须为数组"
        )
    if len(raw) > MAX_SOURCE_IDS:
        raise MergedViewError(
            "MERGED_VIEW_SOURCE_INVALID",
            f"source_ids 不能超过 {MAX_SOURCE_IDS} 个",
        )
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        try:
            value = str(uuid.UUID(str(item).strip()))
        except Exception:
            raise MergedViewError(
                "MERGED_VIEW_SOURCE_INVALID", "source_ids 必须为有效 UUID 数组"
            )
        if value not in seen:
            seen.add(value)
            out.append(value)
    if len(out) < 2:
        raise MergedViewError(
            "MERGED_VIEW_SOURCE_INVALID", "合并视图至少需要 2 张源检查表"
        )
    return out


def normalize_resolutions(raw: Any, source_ids: list[str]) -> dict[str, str]:
    """conflictKey -> chosen source chart UUID string, values in sources."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise MergedViewError(
            "MERGED_VIEW_RESOLUTION_INVALID", "resolutions 必须为对象"
        )
    if len(raw) > MAX_RESOLUTIONS:
        raise MergedViewError(
            "MERGED_VIEW_RESOLUTION_INVALID",
            f"resolutions 不能超过 {MAX_RESOLUTIONS} 项",
        )
    allowed = set(source_ids)
    out: dict[str, str] = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not key or len(key) > MAX_RESOLUTION_KEY_LEN:
            raise MergedViewError(
                "MERGED_VIEW_RESOLUTION_INVALID", "resolutions 键非法"
            )
        try:
            chosen = str(uuid.UUID(str(value).strip()))
        except Exception:
            raise MergedViewError(
                "MERGED_VIEW_RESOLUTION_INVALID",
                "resolutions 的值必须为源检查表 UUID",
            )
        if chosen not in allowed:
            raise MergedViewError(
                "MERGED_VIEW_RESOLUTION_INVALID",
                "resolutions 的值必须属于 source_ids",
            )
        out[key] = chosen
    return out


def validate_strategy(raw: Any) -> str:
    if raw not in STRATEGIES:
        raise MergedViewError(
            "MERGED_VIEW_STRATEGY_INVALID",
            "strategy 必须为 worst / latest / earliest",
        )
    return str(raw)


async def lock_patient_row(
    db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID
) -> Optional[Patient]:
    """Row-lock the patient to serialise merged-view writes (mutual
    exclusion is checked in application code, never a DB unique
    constraint, so offline sync collisions cannot wedge the queue).
    FOR UPDATE is a no-op on SQLite, where the write transaction and
    busy_timeout serialise writers instead."""
    return await db.scalar(
        select(Patient)
        .where(
            Patient.id == patient_id,
            Patient.owner_id == owner_id,
            Patient.deleted_at.is_(None),
        )
        .with_for_update()
    )


async def active_merged_views(
    db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID
) -> list[MergedView]:
    rows = (
        await db.scalars(
            select(MergedView)
            .where(
                MergedView.owner_id == owner_id,
                MergedView.patient_id == patient_id,
                MergedView.deleted_at.is_(None),
                MergedView.conflict_of_id.is_(None),
            )
            .order_by(MergedView.display_date.asc(), MergedView.created_at.asc())
        )
    ).all()
    return list(rows)


async def all_live_merged_views(
    db: AsyncSession, owner_id: uuid.UUID, patient_id: uuid.UUID
) -> list[MergedView]:
    """Active views plus conflict copies (cascade-delete scope)."""
    rows = (
        await db.scalars(
            select(MergedView)
            .where(
                MergedView.owner_id == owner_id,
                MergedView.patient_id == patient_id,
                MergedView.deleted_at.is_(None),
            )
            .order_by(MergedView.created_at.asc())
        )
    ).all()
    return list(rows)


def view_source_ids(view: MergedView) -> list[str]:
    raw = view.source_ids if isinstance(view.source_ids, list) else []
    out: list[str] = []
    for item in raw:
        try:
            out.append(str(uuid.UUID(str(item))))
        except Exception:
            continue
    return out


async def views_using_chart(
    db: AsyncSession,
    owner_id: uuid.UUID,
    patient_id: uuid.UUID,
    chart_id: uuid.UUID,
) -> list[MergedView]:
    target = str(chart_id)
    return [
        view
        for view in await active_merged_views(db, owner_id, patient_id)
        if target in view_source_ids(view)
    ]


async def check_source_charts(
    db: AsyncSession,
    owner_id: uuid.UUID,
    patient_id: uuid.UUID,
    source_ids: list[str],
) -> list[Chart]:
    """Every source must be a live, non-conflict-copy chart of this
    owner and patient. Cross-owner ids are indistinguishable from
    missing ones (no existence leak). Returns charts in source order."""
    wanted = [uuid.UUID(s) for s in source_ids]
    rows = (
        await db.scalars(
            select(Chart).where(
                Chart.id.in_(wanted),
                Chart.owner_id == owner_id,
                Chart.patient_id == patient_id,
                Chart.deleted_at.is_(None),
                Chart.conflict_of_id.is_(None),
            )
        )
    ).all()
    by_id = {str(row.id): row for row in rows}
    missing = [s for s in source_ids if s not in by_id]
    if missing:
        raise MergedViewError(
            "MERGED_VIEW_SOURCE_INVALID",
            "源检查表不存在、已删除或不属于该患者",
            source_ids=missing,
        )
    return [by_id[s] for s in source_ids]


async def conflicting_active_views(
    db: AsyncSession,
    owner_id: uuid.UUID,
    patient_id: uuid.UUID,
    source_ids: list[str],
    *,
    exclude_id: Optional[uuid.UUID] = None,
) -> list[MergedView]:
    wanted = set(source_ids)
    return [
        view
        for view in await active_merged_views(db, owner_id, patient_id)
        if view.id != exclude_id and wanted & set(view_source_ids(view))
    ]


async def check_mutual_exclusion(
    db: AsyncSession,
    owner_id: uuid.UUID,
    patient_id: uuid.UUID,
    source_ids: list[str],
    *,
    exclude_id: Optional[uuid.UUID] = None,
) -> None:
    conflicts = await conflicting_active_views(
        db, owner_id, patient_id, source_ids, exclude_id=exclude_id
    )
    if conflicts:
        used = sorted(
            set(source_ids)
            & set().union(*(set(view_source_ids(v)) for v in conflicts))
        )
        raise MergedViewError(
            "MERGED_VIEW_SOURCE_IN_USE",
            "源检查表已被其他合并视图占用，请先解除该合并视图",
            status_code=409,
            merged_view_ids=[str(v.id) for v in conflicts],
            source_ids=used,
        )


def merged_view_state(view: MergedView) -> dict[str, Any]:
    return {
        "source_ids": view_source_ids(view),
        "display_date": view.display_date.isoformat() if view.display_date else None,
        "strategy": view.strategy,
        "resolutions": copy.deepcopy(view.resolutions or {}),
        "conflict_of_id": str(view.conflict_of_id) if view.conflict_of_id else None,
    }


_STATE_LABELS = {
    "source_ids": "源检查表",
    "display_date": "展示日期",
    "strategy": "合并策略",
    "resolutions": "冲突裁决",
    "conflict_of_id": "冲突副本标记",
}


def diff_merged_view_states(before: dict, after: dict) -> list[dict]:
    changes: list[dict] = []
    for field, label in _STATE_LABELS.items():
        if before.get(field) != after.get(field):
            changes.append(
                {
                    "path": field,
                    "label": label,
                    "old": copy.deepcopy(before.get(field)),
                    "new": copy.deepcopy(after.get(field)),
                }
            )
    return changes


async def soft_delete_merged_views(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    user,
    patient_id: uuid.UUID,
    views: list[MergedView],
    now: datetime,
    actor_user_id: Optional[uuid.UUID],
    source_device_id: Optional[uuid.UUID] = None,
    client_mutation_id: Optional[str] = None,
    audit_metadata: Optional[dict] = None,
    request=None,
) -> None:
    """Cascade soft-delete (patient delete / import overwrite): one
    changelog delete + one ordinary audit event per view. Caller owns
    the transaction and commit."""
    for view in views:
        base_version = int(view.version or 1)
        view.deleted_at = now
        view.version = base_version + 1
        view.updated_at = now
        view.server_seq = await append_changelog(
            db,
            owner_id=owner_id,
            entity_type="merged_view",
            entity_id=view.id,
            op="delete",
            entity_version=view.version,
            changed_fields=None,
            actor_user_id=actor_user_id,
            source_device_id=source_device_id,
            client_mutation_id=client_mutation_id,
        )
    await db.flush()
    async with safe_audit(db):
        for view in views:
            await record_event(
                db,
                owner_id=owner_id,
                user=user,
                entity_type="merged_view",
                entity_id=view.id,
                action="merged_view.delete",
                patient_id=patient_id,
                summary=summarize("merged_view.delete", []),
                metadata=dict(audit_metadata or {}),
                base_version=int(view.version or 1) - 1,
                new_version=int(view.version or 1),
                request=request,
            )


async def cascade_delete_patient_merged_views(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    user,
    patient_id: uuid.UUID,
    now: Optional[datetime] = None,
    actor_user_id: Optional[uuid.UUID] = None,
    source_device_id: Optional[uuid.UUID] = None,
    client_mutation_id: Optional[str] = None,
    audit_metadata: Optional[dict] = None,
    request=None,
) -> list[MergedView]:
    views = await all_live_merged_views(db, owner_id, patient_id)
    if views:
        await soft_delete_merged_views(
            db,
            owner_id=owner_id,
            user=user,
            patient_id=patient_id,
            views=views,
            now=now or datetime.now(timezone.utc),
            actor_user_id=actor_user_id,
            source_device_id=source_device_id,
            client_mutation_id=client_mutation_id,
            audit_metadata=audit_metadata,
            request=request,
        )
    return views


__all__ = [
    "STRATEGIES",
    "MergedViewError",
    "active_merged_views",
    "all_live_merged_views",
    "cascade_delete_patient_merged_views",
    "check_mutual_exclusion",
    "check_source_charts",
    "conflicting_active_views",
    "diff_merged_view_states",
    "lock_patient_row",
    "merged_view_fields",
    "merged_view_state",
    "normalize_resolutions",
    "normalize_source_ids",
    "soft_delete_merged_views",
    "validate_strategy",
    "view_source_ids",
    "views_using_chart",
]
