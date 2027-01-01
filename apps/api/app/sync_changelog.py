"""Sync changelog writer and field extraction helpers.

Every business write allocates a per-owner, strictly monotonic, gapless
seq via a row lock (SELECT ... FOR UPDATE) on sync_owner_counters and
inserts one row into sync_changelog inside the caller's transaction.
"""

from __future__ import annotations

import copy
import uuid
from datetime import date, datetime, timezone
from typing import Any, Literal, Optional

from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db_compat import insert_on_conflict_do_nothing
from app.models import Chart, MergedView, Patient, SyncChangelog, SyncOwnerCounter

EntityType = Literal["patient", "chart", "merged_view", "app_setting"]
SyncOp = Literal["upsert", "delete"]

PATIENT_SYNC_FIELDS = ("record_no", "name", "gender", "birth_date", "phone", "id_card")
MERGED_VIEW_SYNC_FIELDS = (
    "patient_id",
    "source_ids",
    "display_date",
    "strategy",
    "resolutions",
    "conflict_of_id",
)
CHART_SYNC_FIELDS = (
    "patient_id",
    "chart_date",
    "data",
    "bone_loss_percent",
    "smoking",
    "smoking_cigs_per_day",
    "systemic",
    "hba1c",
    "visible_items",
    "conflict_of_id",
)


def serialize_value(value: Any) -> Any:
    """Convert dates/datetimes to ISO strings and UUIDs to str; keep JSONB as-is."""
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def patient_fields(
    patient: Patient, *, include_updated_at: bool = False
) -> dict[str, Any]:
    """Snapshot syncable columns of a Patient (JSONB-safe, deep-copied)."""
    result: dict[str, Any] = {
        field: serialize_value(getattr(patient, field)) for field in PATIENT_SYNC_FIELDS
    }
    if include_updated_at and patient.updated_at is not None:
        result["updated_at"] = serialize_value(patient.updated_at)
    return result


def chart_fields(
    chart: Chart, *, include_updated_at: bool = False
) -> dict[str, Any]:
    """Snapshot syncable columns of a Chart (JSONB-safe, deep-copied)."""
    result: dict[str, Any] = {}
    for field in CHART_SYNC_FIELDS:
        val = getattr(chart, field)
        if field == "data":
            result[field] = copy.deepcopy(val if val is not None else {})
        elif field == "visible_items":
            result[field] = copy.deepcopy(val)
        else:
            result[field] = serialize_value(val)
    if include_updated_at and chart.updated_at is not None:
        result["updated_at"] = serialize_value(chart.updated_at)
    return result


def merged_view_fields(
    view: MergedView, *, include_updated_at: bool = False
) -> dict[str, Any]:
    """Snapshot syncable columns of a MergedView (JSON-safe, deep-copied)."""
    result: dict[str, Any] = {}
    for field in MERGED_VIEW_SYNC_FIELDS:
        val = getattr(view, field)
        if field in ("source_ids", "resolutions"):
            result[field] = copy.deepcopy(val if val is not None else ([] if field == "source_ids" else {}))
        else:
            result[field] = serialize_value(val)
    if include_updated_at and view.updated_at is not None:
        result["updated_at"] = serialize_value(view.updated_at)
    return result


def diff_fields(
    before: dict[str, Any],
    after: dict[str, Any],
    *,
    updated_at: Optional[datetime] = None,
) -> dict[str, Any]:
    """Return only columns whose value changed, plus updated_at when non-empty."""
    changed: dict[str, Any] = {}
    for key, new_val in after.items():
        if key == "updated_at":
            continue
        if before.get(key) != new_val:
            changed[key] = serialize_value(new_val)
    if changed and updated_at is not None:
        changed["updated_at"] = serialize_value(updated_at)
    return changed


def diff_patient_fields(
    before: dict[str, Any],
    after: dict[str, Any],
    *,
    updated_at: Optional[datetime] = None,
) -> dict[str, Any]:
    return diff_fields(before, after, updated_at=updated_at)


def diff_merged_view_fields(
    before: dict[str, Any],
    after: dict[str, Any],
    *,
    updated_at: Optional[datetime] = None,
) -> dict[str, Any]:
    return diff_fields(before, after, updated_at=updated_at)


def diff_chart_fields(
    before: dict[str, Any],
    after: dict[str, Any],
    *,
    updated_at: Optional[datetime] = None,
) -> dict[str, Any]:
    return diff_fields(before, after, updated_at=updated_at)


async def append_changelog(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    entity_type: EntityType,
    entity_id: uuid.UUID,
    op: SyncOp,
    entity_version: int,
    changed_fields: Optional[dict[str, Any]],
    actor_user_id: Optional[uuid.UUID] = None,
    source_device_id: Optional[uuid.UUID] = None,
    client_mutation_id: Optional[str] = None,
    is_conflict_copy: bool = False,
) -> int:
    """在当前业务事务内按 owner_id 行锁分配连续无空洞 seq，并写入 sync_changelog。

    调用方必须负责更新业务行 server_seq = returned_seq（以及 updated_at / version），
    且在同一 db.commit() 内提交，严禁单独 commit。
    """
    now = datetime.now(timezone.utc)
    # 1. Ensure counter row exists without racing. On SQLite this write
    # also takes the DB write lock, serialising allocation (step 2's
    # FOR UPDATE is a no-op there); busy_timeout queues contenders.
    await db.execute(
        insert_on_conflict_do_nothing(
            db,
            SyncOwnerCounter,
            {
                "owner_id": owner_id,
                "current_seq": 0,
                "min_available_seq": 0,
                "updated_at": now,
            },
            [SyncOwnerCounter.owner_id],
        )
    )
    # 2. Row-lock the owner's counter for gapless monotonic allocation.
    current_seq = (
        await db.execute(
            select(SyncOwnerCounter.current_seq)
            .where(SyncOwnerCounter.owner_id == owner_id)
            .with_for_update()
        )
    ).scalar_one()
    next_seq = int(current_seq) + 1
    # 3. Advance counter.
    await db.execute(
        update(SyncOwnerCounter)
        .where(SyncOwnerCounter.owner_id == owner_id)
        .values(current_seq=next_seq, updated_at=func.now())
    )
    # 4. Append changelog row (delete always carries changed_fields=None).
    payload = None
    if op != "delete" and changed_fields is not None:
        payload = {k: serialize_value(v) for k, v in changed_fields.items()}
    await db.execute(
        insert(SyncChangelog).values(
            owner_id=owner_id,
            seq=next_seq,
            entity_type=entity_type,
            entity_id=entity_id,
            op=op,
            entity_version=int(entity_version),
            changed_fields=payload,
            source_device_id=source_device_id,
            actor_user_id=actor_user_id,
            client_mutation_id=client_mutation_id,
            is_conflict_copy=bool(is_conflict_copy),
            created_at=now,
        )
    )
    return next_seq
