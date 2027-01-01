"""Desktop sync protocol service (preflight, snapshot, pull, push & conflict arbitration)."""

from __future__ import annotations

import base64
import copy
import json
import logging
import math
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import (
    chart_state,
    diff_chart_states,
    diff_patient,
    patient_state,
    record_event,
    safe_audit,
    summarize,
)
from app.config import settings
from app.merged_views import (
    MergedViewError,
    cascade_delete_patient_merged_views,
    check_source_charts,
    conflicting_active_views,
    diff_merged_view_states,
    merged_view_state,
    normalize_source_ids,
    validate_strategy,
    view_source_ids,
    views_using_chart,
)
from app.models import (
    Chart,
    MergedView,
    Patient,
    PatientEditLock,
    SyncChangelog,
    SyncIdempotencyKey,
    SyncOwnerCounter,
    UserSetting,
)
from app.schemas import smoking_tier_from_cigs
from app.sync_auth import SyncContext
from app.sync_changelog import (
    append_changelog,
    chart_fields,
    diff_chart_fields,
    diff_merged_view_fields,
    diff_patient_fields,
    merged_view_fields,
    patient_fields,
    serialize_value,
)

logger = logging.getLogger(__name__)

# Frozen UUIDv5 namespaces from docs/desktop-sync-contract.md section 6.6
SYNC_CONFLICT_NAMESPACE = uuid.UUID("a3b5c7d9-1e2f-4a6b-8c9d-0e1f2a3b4c5d")
USER_SETTING_NS = uuid.UUID("b4c6d8e0-2f3a-4b5c-9d0e-1f2a3b4c5d6e")

ENTITY_ORDER: tuple[str, ...] = ("patient", "chart", "merged_view", "app_setting")

VALID_GENDERS = frozenset({"male", "female", ""})
VALID_SMOKING = frozenset({"", "none", "light", "heavy"})
VALID_SYSTEMIC = frozenset({"", "none", "present"})
from app.schemas import preserve_optional_metric_fields, validate_chart_data_metrics

VALID_PERIO_ITEMS = frozenset({"pd", "gm", "bop", "pi", "mob", "furc", "ktw", "sup"})

PATIENT_WHITELIST = frozenset(
    {"record_no", "name", "gender", "birth_date", "phone", "id_card"}
)
CHART_WHITELIST = frozenset(
    {
        "patient_id",
        "chart_date",
        "data",
        "bone_loss_percent",
        "smoking",
        "smoking_cigs_per_day",
        "systemic",
        "hba1c",
        "visible_items",
    }
)
MERGED_VIEW_WHITELIST = frozenset(
    {"patient_id", "source_ids", "display_date", "strategy", "resolutions"}
)
SETTING_WHITELIST = frozenset({"key", "value"})

ENTITY_WHITELISTS = {
    "patient": PATIENT_WHITELIST,
    "chart": CHART_WHITELIST,
    "merged_view": MERGED_VIEW_WHITELIST,
    "app_setting": SETTING_WHITELIST,
}

SYSTEM_FORBIDDEN_KEYS = frozenset(
    {
        "owner_id",
        "id",
        "version",
        "server_seq",
        "created_at",
        "updated_at",
        "deleted_at",
        "conflict_of_id",
    }
)

RESERVED_SETTING_EXACT = frozenset({"allow_register", "require_approval"})
RESERVED_SETTING_PREFIXES = ("system.", "sync_changelog_")

RETRYABLE_SQLSTATES = frozenset({"55P03", "40P01", "40001", "57014"})


class _RejectMutation(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_iso_datetime(value: Any, *, field_name: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} 必须是 ISO 时间字符串")
    text_val = value.strip()
    if text_val.endswith("Z"):
        text_val = text_val[:-1] + "+00:00"
    dt = datetime.fromisoformat(text_val)
    return _as_utc(dt)


def _parse_uuid(value: Any) -> uuid.UUID:
    if isinstance(value, uuid.UUID):
        return value
    if not isinstance(value, str) or not value.strip():
        raise ValueError("UUID 不能为空")
    return uuid.UUID(value.strip())


def _encode_cursor(entity_type: str, entity_id: Optional[uuid.UUID]) -> str:
    raw = json.dumps(
        {"t": entity_type, "id": str(entity_id) if entity_id is not None else None},
        separators=(",", ":"),
    ).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> tuple[str, Optional[uuid.UUID]]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("cursor not dict")
        t = payload.get("t")
        if t not in ENTITY_ORDER:
            raise ValueError("invalid entity type")
        raw_id = payload.get("id")
        eid = None if raw_id is None else uuid.UUID(str(raw_id))
        return t, eid
    except Exception:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_CURSOR", "message": "无效的分页游标"},
        )


async def _get_owner_counter(db: AsyncSession, owner_id: uuid.UUID) -> tuple[int, int]:
    """Return (current_seq, min_available_seq) for owner_id."""
    row = await db.get(SyncOwnerCounter, owner_id)
    if row is None:
        return 0, 0
    return int(row.current_seq), int(row.min_available_seq)


def _raise_cursor_expired(min_available_seq: int, current_seq: int) -> None:
    raise HTTPException(
        status_code=410,
        detail={
            "code": "CURSOR_EXPIRED",
            "message": "同步游标已过期或超出服务端当前序列，请执行全量快照重同步",
            "min_available_seq": int(min_available_seq),
            "current_seq": int(current_seq),
        },
    )


def _model_for_type(entity_type: str):
    if entity_type == "patient":
        return Patient
    if entity_type == "chart":
        return Chart
    if entity_type == "merged_view":
        return MergedView
    return UserSetting


# ---- Serializers ---------------------------------------------------------


def _serialize_patient_row(p: Patient) -> dict[str, Any]:
    row = {
        "id": str(p.id),
        "record_no": p.record_no,
        "name": p.name,
        "gender": p.gender or "",
        "birth_date": p.birth_date or "",
        "phone": p.phone or "",
        "id_card": p.id_card or "",
        "version": int(p.version or 1),
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }
    if p.deleted_at is not None:
        row["deleted_at"] = p.deleted_at.isoformat()
    return row


def _serialize_chart_row(c: Chart) -> dict[str, Any]:
    row = {
        "id": str(c.id),
        "patient_id": str(c.patient_id),
        "chart_date": c.chart_date.isoformat() if c.chart_date else None,
        "data": copy.deepcopy(c.data if c.data is not None else {}),
        "bone_loss_percent": c.bone_loss_percent,
        "smoking": c.smoking or "",
        "smoking_cigs_per_day": c.smoking_cigs_per_day,
        "systemic": c.systemic or "",
        "hba1c": c.hba1c,
        "visible_items": copy.deepcopy(c.visible_items),
        "conflict_of_id": str(c.conflict_of_id) if c.conflict_of_id else None,
        "version": int(c.version or 1),
        "created_at": c.created_at.isoformat() if c.created_at else None,
        "updated_at": c.updated_at.isoformat() if c.updated_at else None,
    }
    if c.deleted_at is not None:
        row["deleted_at"] = c.deleted_at.isoformat()
    return row


def _serialize_merged_view_row(v: MergedView) -> dict[str, Any]:
    row = {
        "id": str(v.id),
        "patient_id": str(v.patient_id),
        "source_ids": view_source_ids(v),
        "display_date": v.display_date.isoformat() if v.display_date else None,
        "strategy": v.strategy,
        "resolutions": copy.deepcopy(v.resolutions or {}),
        "conflict_of_id": str(v.conflict_of_id) if v.conflict_of_id else None,
        "version": int(v.version or 1),
        "created_at": v.created_at.isoformat() if v.created_at else None,
        "updated_at": v.updated_at.isoformat() if v.updated_at else None,
    }
    if v.deleted_at is not None:
        row["deleted_at"] = v.deleted_at.isoformat()
    return row


def _serialize_setting_row(s: UserSetting) -> dict[str, Any]:
    row = {
        "id": str(s.id),
        "key": s.key,
        "value": copy.deepcopy(s.value),
        "version": int(s.version or 1),
        "created_at": s.created_at.isoformat() if s.created_at else None,
        "updated_at": s.updated_at.isoformat() if s.updated_at else None,
    }
    if s.deleted_at is not None:
        row["deleted_at"] = s.deleted_at.isoformat()
    return row


def _setting_fields(s: UserSetting, *, include_updated_at: bool = True) -> dict[str, Any]:
    res: dict[str, Any] = {
        "key": s.key,
        "value": copy.deepcopy(s.value),
    }
    if include_updated_at and s.updated_at is not None:
        res["updated_at"] = serialize_value(s.updated_at)
    return res


def _conflict_copy_id(owner_id: uuid.UUID, device_id: uuid.UUID, mutation_id: str) -> uuid.UUID:
    return uuid.uuid5(SYNC_CONFLICT_NAMESPACE, f"{owner_id}:{device_id}:{mutation_id}")


def user_setting_entity_id(owner_id: uuid.UUID, key: str) -> uuid.UUID:
    return uuid.uuid5(USER_SETTING_NS, f"{owner_id}:{key}")


def _compute_client_wins(
    *,
    server_now: datetime,
    client_sent_at: datetime,
    client_updated_at: datetime,
    server_updated_at: datetime,
) -> bool:
    """Apply contract 6.6(1) clock-skew compensation with 1s server-wins tie-break."""
    effective_client_ts = _effective_client_ts(
        server_now=server_now,
        client_sent_at=client_sent_at,
        client_updated_at=client_updated_at,
    )
    diff_seconds = (effective_client_ts - _as_utc(server_updated_at)).total_seconds()
    return diff_seconds > 1.0


def _effective_client_ts(
    *,
    server_now: datetime,
    client_sent_at: datetime,
    client_updated_at: datetime,
) -> datetime:
    """Client timestamp translated onto the server clock (contract 6.6)."""
    skew = server_now - client_sent_at
    return min(client_updated_at + skew, server_now)


def _is_retryable_db_error(exc: BaseException) -> bool:
    if isinstance(exc, DBAPIError):
        orig = getattr(exc, "orig", None)
        sqlstate = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
        if sqlstate in RETRYABLE_SQLSTATES:
            return True
    if isinstance(exc, OperationalError):
        return True
    return False


# ---- Validation helpers --------------------------------------------------


def _check_patch_keys(entity_type: str, patch: dict[str, Any]) -> None:
    whitelist = ENTITY_WHITELISTS[entity_type]
    for key in patch:
        if key in SYSTEM_FORBIDDEN_KEYS or key not in whitelist:
            raise _RejectMutation("FIELD_NOT_ALLOWED", f"不允许写入字段: {key}")


def _validate_patient_patch(patch: dict[str, Any], *, is_create: bool) -> dict[str, Any]:
    _check_patch_keys("patient", patch)
    out: dict[str, Any] = {}
    if "name" in patch:
        v = patch["name"]
        if not isinstance(v, str):
            raise _RejectMutation("VALIDATION_ERROR", "name 必须为字符串")
        v = v.strip()
        if not v or len(v) > 128:
            raise _RejectMutation("VALIDATION_ERROR", "name 不能为空且长度不超过 128")
        out["name"] = v
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建患者缺少必填字段: name")

    if "record_no" in patch:
        v = patch["record_no"]
        if not isinstance(v, str):
            raise _RejectMutation("VALIDATION_ERROR", "record_no 必须为字符串")
        v = v.strip()
        if not v or len(v) > 64:
            raise _RejectMutation("VALIDATION_ERROR", "record_no 不能为空且长度不超过 64")
        out["record_no"] = v
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建患者缺少必填字段: record_no")

    if "gender" in patch:
        v = patch["gender"]
        if not isinstance(v, str) or v not in VALID_GENDERS:
            raise _RejectMutation("VALIDATION_ERROR", "gender 非法")
        out["gender"] = v

    if "birth_date" in patch:
        v = patch["birth_date"]
        if not isinstance(v, str):
            raise _RejectMutation("VALIDATION_ERROR", "birth_date 必须为字符串")
        v = v.strip()
        if len(v) > 32:
            raise _RejectMutation("VALIDATION_ERROR", "birth_date 长度不能超过 32")
        out["birth_date"] = v

    if "phone" in patch:
        v = patch["phone"]
        if not isinstance(v, str):
            raise _RejectMutation("VALIDATION_ERROR", "phone 必须为字符串")
        v = v.strip()
        if len(v) > 32:
            raise _RejectMutation("VALIDATION_ERROR", "phone 长度不能超过 32")
        out["phone"] = v

    if "id_card" in patch:
        v = patch["id_card"]
        if not isinstance(v, str):
            raise _RejectMutation("VALIDATION_ERROR", "id_card 必须为字符串")
        v = v.strip().upper()
        if len(v) > 32:
            raise _RejectMutation("VALIDATION_ERROR", "id_card 长度不能超过 32")
        out["id_card"] = v

    return out


def _validate_chart_patch(patch: dict[str, Any], *, is_create: bool) -> dict[str, Any]:
    _check_patch_keys("chart", patch)
    out: dict[str, Any] = {}

    if "patient_id" in patch:
        try:
            out["patient_id"] = _parse_uuid(patch["patient_id"])
        except Exception:
            raise _RejectMutation("VALIDATION_ERROR", "patient_id 必须为有效 UUID")
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建检查表缺少必填字段: patient_id")

    if "chart_date" in patch:
        v = patch["chart_date"]
        if not isinstance(v, str) or len(v.strip()) != 10:
            raise _RejectMutation("VALIDATION_ERROR", "chart_date 必须为 YYYY-MM-DD 格式")
        try:
            out["chart_date"] = date.fromisoformat(v.strip())
        except ValueError:
            raise _RejectMutation("VALIDATION_ERROR", "chart_date 无法解析为日期")
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建检查表缺少必填字段: chart_date")

    if "data" in patch:
        v = patch["data"]
        if not isinstance(v, dict):
            raise _RejectMutation("VALIDATION_ERROR", "data 必须为对象(dict)")
        try:
            json.dumps(v, allow_nan=False)
        except (TypeError, ValueError):
            raise _RejectMutation("VALIDATION_ERROR", "data 必须为合法 JSON 对象")
        try:
            validate_chart_data_metrics(v)
        except ValueError as exc:
            raise _RejectMutation("VALIDATION_ERROR", str(exc))
        out["data"] = copy.deepcopy(v)

    if "bone_loss_percent" in patch:
        v = patch["bone_loss_percent"]
        if v is None:
            out["bone_loss_percent"] = None
        elif isinstance(v, bool) or not isinstance(v, (int, float)):
            raise _RejectMutation("VALIDATION_ERROR", "bone_loss_percent 必须为数值或 null")
        else:
            fv = float(v)
            if not math.isfinite(fv) or fv < 0 or fv > 100:
                raise _RejectMutation("VALIDATION_ERROR", "bone_loss_percent 必须在 0-100 之间")
            out["bone_loss_percent"] = fv

    if "smoking" in patch:
        v = patch["smoking"]
        if not isinstance(v, str) or v not in VALID_SMOKING:
            raise _RejectMutation("VALIDATION_ERROR", "smoking 非法")
        out["smoking"] = v

    if "smoking_cigs_per_day" in patch:
        v = patch["smoking_cigs_per_day"]
        if v is None:
            out["smoking_cigs_per_day"] = None
        elif isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > 200:
            raise _RejectMutation("VALIDATION_ERROR", "smoking_cigs_per_day 须为 0-200 整数或 null")
        else:
            out["smoking_cigs_per_day"] = v

    if "systemic" in patch:
        v = patch["systemic"]
        if not isinstance(v, str) or v not in VALID_SYSTEMIC:
            raise _RejectMutation("VALIDATION_ERROR", "systemic 非法")
        out["systemic"] = v

    if "hba1c" in patch:
        v = patch["hba1c"]
        if v is None:
            out["hba1c"] = None
        elif isinstance(v, bool) or not isinstance(v, (int, float)):
            raise _RejectMutation("VALIDATION_ERROR", "hba1c 须为数值或 null")
        else:
            fv = float(v)
            if not math.isfinite(fv) or fv < 3.0 or fv > 20.0:
                raise _RejectMutation("VALIDATION_ERROR", "hba1c 必须在 3.0-20.0 之间")
            out["hba1c"] = fv

    if (
        "smoking" in out
        and "smoking_cigs_per_day" in out
        and out["smoking"] not in (None, "")
        and out["smoking_cigs_per_day"] is not None
        and smoking_tier_from_cigs(out["smoking_cigs_per_day"]) != out["smoking"]
    ):
        raise _RejectMutation(
            "VALIDATION_ERROR",
            f"smoking={out['smoking']} 与 smoking_cigs_per_day={out['smoking_cigs_per_day']} 矛盾",
        )
    if (
        "systemic" in out
        and "hba1c" in out
        and out["systemic"] == "none"
        and out["hba1c"] is not None
    ):
        raise _RejectMutation(
            "VALIDATION_ERROR",
            f"systemic=none 与 hba1c={out['hba1c']} 矛盾",
        )

    if "visible_items" in patch:
        v = patch["visible_items"]
        if v is None:
            out["visible_items"] = None
        elif (
            not isinstance(v, list)
            or len(v) < 1
            or len(v) > 8
            or not all(isinstance(item, str) and item in VALID_PERIO_ITEMS for item in v)
        ):
            raise _RejectMutation("VALIDATION_ERROR", "visible_items 必须为 1-8 个有效项的子集或 null")
        else:
            out["visible_items"] = list(v)

    return out


def _validate_merged_view_patch(patch: dict[str, Any], *, is_create: bool) -> dict[str, Any]:
    _check_patch_keys("merged_view", patch)
    out: dict[str, Any] = {}

    if "patient_id" in patch:
        try:
            out["patient_id"] = _parse_uuid(patch["patient_id"])
        except Exception:
            raise _RejectMutation("VALIDATION_ERROR", "patient_id 必须为有效 UUID")
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建合并视图缺少必填字段: patient_id")

    if "source_ids" in patch:
        try:
            out["source_ids"] = normalize_source_ids(patch["source_ids"])
        except MergedViewError as exc:
            raise _RejectMutation(exc.code, exc.message)
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建合并视图缺少必填字段: source_ids")

    if "display_date" in patch:
        v = patch["display_date"]
        if not isinstance(v, str) or len(v.strip()) != 10:
            raise _RejectMutation("VALIDATION_ERROR", "display_date 必须为 YYYY-MM-DD 格式")
        try:
            out["display_date"] = date.fromisoformat(v.strip())
        except ValueError:
            raise _RejectMutation("VALIDATION_ERROR", "display_date 无法解析为日期")

    if "strategy" in patch:
        try:
            out["strategy"] = validate_strategy(patch["strategy"])
        except MergedViewError as exc:
            raise _RejectMutation(exc.code, exc.message)

    if "resolutions" in patch:
        v = patch["resolutions"]
        if not isinstance(v, dict) or len(v) > 5000:
            raise _RejectMutation("VALIDATION_ERROR", "resolutions 必须为对象")
        resolutions: dict[str, str] = {}
        for key, value in v.items():
            if not isinstance(key, str) or not key or len(key) > 128:
                raise _RejectMutation("VALIDATION_ERROR", "resolutions 键非法")
            try:
                resolutions[key] = str(_parse_uuid(value))
            except Exception:
                raise _RejectMutation(
                    "VALIDATION_ERROR", "resolutions 的值必须为源检查表 UUID"
                )
        out["resolutions"] = resolutions

    return out


def _merged_view_state_of(view: MergedView) -> dict[str, Any]:
    return {
        "patient_id": view.patient_id,
        "source_ids": view_source_ids(view),
        "display_date": view.display_date,
        "strategy": view.strategy,
        "resolutions": copy.deepcopy(view.resolutions or {}),
    }


def _merged_patch_matches_row(view: MergedView, state: dict[str, Any]) -> bool:
    return _merged_view_state_of(view) == state


def _validate_setting_key(raw_key: Any) -> str:
    if not isinstance(raw_key, str):
        raise _RejectMutation("VALIDATION_ERROR", "key 必须为字符串")
    key = raw_key.strip()
    if not key or len(key) > 128:
        raise _RejectMutation("VALIDATION_ERROR", "key 长度必须为 1-128")
    if key in RESERVED_SETTING_EXACT or key.startswith(RESERVED_SETTING_PREFIXES):
        raise _RejectMutation("RESERVED_SETTING_KEY", f"保留设置键不允许同步: {key}")
    return key


def _validate_setting_patch(patch: dict[str, Any], *, is_create: bool) -> dict[str, Any]:
    _check_patch_keys("app_setting", patch)
    out: dict[str, Any] = {}
    if "key" in patch:
        out["key"] = _validate_setting_key(patch["key"])
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建设置缺少必填字段: key")

    if "value" in patch:
        val = patch["value"]
        try:
            json.dumps(val, allow_nan=False)
        except (TypeError, ValueError):
            raise _RejectMutation("VALIDATION_ERROR", "value 必须为合法 JSON 值")
        out["value"] = copy.deepcopy(val)
    elif is_create:
        raise _RejectMutation("VALIDATION_ERROR", "新建设置缺少必填字段: value")
    return out


def _chart_patch_matches_row(chart: Chart, validated: dict[str, Any]) -> bool:
    for k, v in validated.items():
        if k == "patient_id":
            if chart.patient_id != v:
                return False
        elif k == "chart_date":
            if chart.chart_date != v:
                return False
        elif k == "data":
            if (chart.data if chart.data is not None else {}) != v:
                return False
        elif k == "bone_loss_percent":
            if chart.bone_loss_percent != v:
                return False
        elif k == "smoking":
            if (chart.smoking or "") != v:
                return False
        elif k == "smoking_cigs_per_day":
            if chart.smoking_cigs_per_day != v:
                return False
        elif k == "systemic":
            if (chart.systemic or "") != v:
                return False
        elif k == "hba1c":
            if chart.hba1c != v:
                return False
        elif k == "visible_items":
            if chart.visible_items != v:
                return False
    return True


def _patient_patch_matches_row(patient: Patient, validated: dict[str, Any]) -> bool:
    for k, v in validated.items():
        if (getattr(patient, k) or "") != v:
            return False
    return True


# ---- Preflight -----------------------------------------------------------


async def get_preflight(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    entity_type: Optional[str],
    cursor: Optional[str],
    limit: int,
) -> dict[str, Any]:
    server_now = _now()
    current_seq, _ = await _get_owner_counter(db, ctx.owner_id)

    patients_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Patient)
                .where(Patient.owner_id == ctx.owner_id, Patient.deleted_at.is_(None))
            )
        ).scalar_one()
    )
    charts_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Chart)
                .where(Chart.owner_id == ctx.owner_id, Chart.deleted_at.is_(None))
            )
        ).scalar_one()
    )
    merged_views_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(MergedView)
                .where(
                    MergedView.owner_id == ctx.owner_id,
                    MergedView.deleted_at.is_(None),
                )
            )
        ).scalar_one()
    )
    settings_count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(UserSetting)
                .where(UserSetting.owner_id == ctx.owner_id, UserSetting.deleted_at.is_(None))
            )
        ).scalar_one()
    )

    if entity_type is not None and entity_type not in ENTITY_ORDER:
        raise HTTPException(
            status_code=400,
            detail={"code": "VALIDATION_ERROR", "message": "无效的 entity_type"},
        )

    start_type: str
    last_id: Optional[uuid.UUID] = None
    if cursor:
        cur_t, cur_id = _decode_cursor(cursor)
        if entity_type is not None and cur_t != entity_type:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_CURSOR", "message": "游标类型与参数不匹配"},
            )
        start_type = cur_t
        last_id = cur_id
    else:
        start_type = entity_type or ENTITY_ORDER[0]

    types_to_scan = (
        (entity_type,)
        if entity_type is not None
        else ENTITY_ORDER[ENTITY_ORDER.index(start_type) :]
    )

    items: list[dict[str, Any]] = []
    remaining = limit + 1
    for idx, t in enumerate(types_to_scan):
        if remaining <= 0:
            break
        cur_after = last_id if idx == 0 else None
        if t == "patient":
            stmt = (
                select(
                    Patient.id,
                    Patient.version,
                    Patient.updated_at,
                    Patient.record_no,
                )
                .where(Patient.owner_id == ctx.owner_id, Patient.deleted_at.is_(None))
            )
            if cur_after is not None:
                stmt = stmt.where(Patient.id > cur_after)
            stmt = stmt.order_by(Patient.id.asc()).limit(remaining)
            for pid, ver, upd, rec_no in (await db.execute(stmt)).all():
                items.append(
                    {
                        "entity_type": "patient",
                        "entity_id": str(pid),
                        "version": int(ver or 1),
                        "updated_at": upd.isoformat() if upd else None,
                        "record_no": rec_no,
                    }
                )
        elif t == "chart":
            stmt = (
                select(
                    Chart.id,
                    Chart.patient_id,
                    Chart.chart_date,
                    Chart.version,
                    Chart.updated_at,
                    Chart.conflict_of_id,
                )
                .where(Chart.owner_id == ctx.owner_id, Chart.deleted_at.is_(None))
            )
            if cur_after is not None:
                stmt = stmt.where(Chart.id > cur_after)
            stmt = stmt.order_by(Chart.id.asc()).limit(remaining)
            for cid, pid, cdate, ver, upd, cof in (await db.execute(stmt)).all():
                items.append(
                    {
                        "entity_type": "chart",
                        "entity_id": str(cid),
                        "patient_id": str(pid),
                        "chart_date": cdate.isoformat() if cdate else None,
                        "version": int(ver or 1),
                        "updated_at": upd.isoformat() if upd else None,
                        "conflict_of_id": str(cof) if cof else None,
                    }
                )
        elif t == "merged_view":
            stmt = (
                select(
                    MergedView.id,
                    MergedView.patient_id,
                    MergedView.display_date,
                    MergedView.version,
                    MergedView.updated_at,
                    MergedView.conflict_of_id,
                )
                .where(
                    MergedView.owner_id == ctx.owner_id,
                    MergedView.deleted_at.is_(None),
                )
            )
            if cur_after is not None:
                stmt = stmt.where(MergedView.id > cur_after)
            stmt = stmt.order_by(MergedView.id.asc()).limit(remaining)
            for vid, pid, ddate, ver, upd, cof in (await db.execute(stmt)).all():
                items.append(
                    {
                        "entity_type": "merged_view",
                        "entity_id": str(vid),
                        "patient_id": str(pid),
                        "display_date": ddate.isoformat() if ddate else None,
                        "version": int(ver or 1),
                        "updated_at": upd.isoformat() if upd else None,
                        "conflict_of_id": str(cof) if cof else None,
                    }
                )
        else:
            stmt = (
                select(
                    UserSetting.id,
                    UserSetting.key,
                    UserSetting.version,
                    UserSetting.updated_at,
                )
                .where(UserSetting.owner_id == ctx.owner_id, UserSetting.deleted_at.is_(None))
            )
            if cur_after is not None:
                stmt = stmt.where(UserSetting.id > cur_after)
            stmt = stmt.order_by(UserSetting.id.asc()).limit(remaining)
            for sid, key, ver, upd in (await db.execute(stmt)).all():
                items.append(
                    {
                        "entity_type": "app_setting",
                        "entity_id": str(sid),
                        "key": key,
                        "version": int(ver or 1),
                        "updated_at": upd.isoformat() if upd else None,
                    }
                )
        remaining = (limit + 1) - len(items)

    has_more = len(items) > limit
    if has_more:
        items = items[:limit]
    next_cursor = None
    if has_more and items:
        last_item = items[-1]
        next_cursor = _encode_cursor(last_item["entity_type"], uuid.UUID(last_item["entity_id"]))

    return {
        "server_now": server_now.isoformat(),
        "current_seq": current_seq,
        "counts": {
            "patients": patients_count,
            "charts": charts_count,
            "merged_views": merged_views_count,
            "app_settings": settings_count,
        },
        "items": items,
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


# ---- Snapshot ------------------------------------------------------------


async def _fetch_snapshot_batch(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    entity_type: str,
    after_id: Optional[uuid.UUID],
    limit: int,
) -> tuple[list[dict[str, Any]], bool, Optional[uuid.UUID]]:
    model = _model_for_type(entity_type)
    stmt = select(model).where(model.owner_id == owner_id, model.deleted_at.is_(None))
    if after_id is not None:
        stmt = stmt.where(model.id > after_id)
    stmt = stmt.order_by(model.id.asc()).limit(limit + 1)
    rows = list((await db.scalars(stmt)).all())
    has_more_in_type = len(rows) > limit
    if has_more_in_type:
        rows = rows[:limit]
    items: list[dict[str, Any]] = []
    for r in rows:
        if entity_type == "patient":
            serialized = _serialize_patient_row(r)
        elif entity_type == "chart":
            serialized = _serialize_chart_row(r)
        elif entity_type == "merged_view":
            serialized = _serialize_merged_view_row(r)
        else:
            serialized = _serialize_setting_row(r)
        items.append(
            {
                "entity_type": entity_type,
                "entity_id": str(r.id),
                "version": int(r.version or 1),
                "server_seq": int(r.server_seq or 0),
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
                "row": serialized,
            }
        )
    last_id = rows[-1].id if rows else None
    return items, has_more_in_type, last_id


async def _next_non_empty_type(
    db: AsyncSession, owner_id: uuid.UUID, after_type: str
) -> Optional[str]:
    idx = ENTITY_ORDER.index(after_type)
    for t in ENTITY_ORDER[idx + 1 :]:
        model = _model_for_type(t)
        exists = await db.scalar(
            select(model.id)
            .where(model.owner_id == owner_id, model.deleted_at.is_(None))
            .limit(1)
        )
        if exists is not None:
            return t
    return None


async def get_snapshot(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    snapshot_seq: Optional[int],
    entity_type: Optional[str],
    cursor: Optional[str],
    limit: int,
) -> dict[str, Any]:
    server_now = _now()
    current_seq, min_available_seq = await _get_owner_counter(db, ctx.owner_id)

    if snapshot_seq is None:
        effective_seq = current_seq
    else:
        if snapshot_seq < min_available_seq or snapshot_seq > current_seq:
            _raise_cursor_expired(min_available_seq, current_seq)
        effective_seq = snapshot_seq

    if entity_type is not None and entity_type not in ENTITY_ORDER:
        raise HTTPException(
            status_code=400,
            detail={"code": "VALIDATION_ERROR", "message": "无效的 entity_type"},
        )

    after_id: Optional[uuid.UUID] = None
    if cursor:
        cur_t, cur_id = _decode_cursor(cursor)
        if entity_type is not None and cur_t != entity_type:
            raise HTTPException(
                status_code=400,
                detail={"code": "INVALID_CURSOR", "message": "游标类型与参数不匹配"},
            )
        active_type = cur_t
        after_id = cur_id
    else:
        active_type = entity_type or ENTITY_ORDER[0]

    # When auto-advancing from the very beginning with no cursor/entity_type,
    # skip empty leading entity types to avoid wasted empty round-trips.
    items, has_more_in_type, last_id = await _fetch_snapshot_batch(
        db,
        owner_id=ctx.owner_id,
        entity_type=active_type,
        after_id=after_id,
        limit=limit,
    )
    if entity_type is None and cursor is None and not items:
        next_t = await _next_non_empty_type(db, ctx.owner_id, active_type)
        if next_t is not None:
            active_type = next_t
            items, has_more_in_type, last_id = await _fetch_snapshot_batch(
                db,
                owner_id=ctx.owner_id,
                entity_type=active_type,
                after_id=None,
                limit=limit,
            )

    if has_more_in_type and last_id is not None:
        next_cursor = _encode_cursor(active_type, last_id)
        next_entity_type = active_type
        has_more = True
    elif entity_type is None:
        next_t = await _next_non_empty_type(db, ctx.owner_id, active_type)
        if next_t is not None:
            next_cursor = _encode_cursor(next_t, None)
            next_entity_type = next_t
            has_more = True
        else:
            next_cursor = None
            next_entity_type = None
            has_more = False
    else:
        next_cursor = None
        next_entity_type = None
        has_more = False

    return {
        "snapshot_seq": effective_seq,
        "server_now": server_now.isoformat(),
        "entity_type": active_type,
        "items": items,
        "next_cursor": next_cursor,
        "next_entity_type": next_entity_type,
        "has_more": has_more,
    }


# ---- Pull ----------------------------------------------------------------


async def pull_changes(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    after_seq: int,
    limit: int,
) -> dict[str, Any]:
    server_now = _now()
    current_seq, min_available_seq = await _get_owner_counter(db, ctx.owner_id)

    if after_seq < min_available_seq or after_seq > current_seq:
        _raise_cursor_expired(min_available_seq, current_seq)

    rows = list(
        (
            await db.scalars(
                select(SyncChangelog)
                .where(
                    SyncChangelog.owner_id == ctx.owner_id,
                    SyncChangelog.seq > after_seq,
                )
                .order_by(SyncChangelog.seq.asc())
                .limit(limit + 1)
            )
        ).all()
    )
    has_more = len(rows) > limit
    if has_more:
        rows = rows[:limit]

    next_seq = int(rows[-1].seq) if rows else int(after_seq)

    # Group rows by (entity_type, entity_id) preserving seq ascending order.
    groups: dict[tuple[str, uuid.UUID], list[SyncChangelog]] = {}
    for row in rows:
        key = (row.entity_type, row.entity_id)
        groups.setdefault(key, []).append(row)

    events: list[dict[str, Any]] = []
    for (etype, eid), group in groups.items():
        latest = group[-1]
        is_self_only = all(
            (r.source_device_id == ctx.device_id and not r.is_conflict_copy)
            for r in group
        )
        if is_self_only:
            events.append(
                {
                    "seq": int(latest.seq),
                    "entity_type": etype,
                    "entity_id": str(eid),
                    "op": latest.op,
                    "entity_version": int(latest.entity_version),
                    "self": True,
                }
            )
            continue

        has_conflict_copy = any(r.is_conflict_copy for r in group)
        if latest.op == "delete":
            conflict_of_id = None
            if etype in ("chart", "merged_view") and has_conflict_copy:
                for r in reversed(group):
                    if r.changed_fields and "conflict_of_id" in r.changed_fields:
                        conflict_of_id = r.changed_fields["conflict_of_id"]
                        break
            events.append(
                {
                    "seq": int(latest.seq),
                    "entity_type": etype,
                    "entity_id": str(eid),
                    "op": "delete",
                    "entity_version": int(latest.entity_version),
                    "changed_fields": None,
                    "is_conflict_copy": has_conflict_copy,
                    "conflict_of_id": conflict_of_id,
                    "self": False,
                    "created_at": latest.created_at.isoformat() if latest.created_at else None,
                }
            )
        else:
            # Merge ALL upsert entries after the last delete in seq ascending order.
            # This preserves both non-self and self changes when mixed for one entity.
            merged: dict[str, Any] = {}
            for r in group:
                if r.op == "delete":
                    merged = {}
                elif r.changed_fields:
                    merged.update(copy.deepcopy(r.changed_fields))
            conflict_of_id = (
                merged.get("conflict_of_id")
                if etype in ("chart", "merged_view")
                else None
            )
            if (
                etype in ("chart", "merged_view")
                and has_conflict_copy
                and conflict_of_id is None
            ):
                c_row = await db.get(_model_for_type(etype), eid)
                if c_row is not None and c_row.owner_id == ctx.owner_id:
                    conflict_of_id = (
                        str(c_row.conflict_of_id) if c_row.conflict_of_id else None
                    )
                    merged["conflict_of_id"] = conflict_of_id
                    if "patient_id" not in merged:
                        merged["patient_id"] = str(c_row.patient_id)
            events.append(
                {
                    "seq": int(latest.seq),
                    "entity_type": etype,
                    "entity_id": str(eid),
                    "op": "upsert",
                    "entity_version": int(latest.entity_version),
                    "changed_fields": merged,
                    "is_conflict_copy": has_conflict_copy,
                    "conflict_of_id": conflict_of_id,
                    "self": False,
                    "created_at": latest.created_at.isoformat() if latest.created_at else None,
                }
            )

    events.sort(key=lambda ev: ev["seq"])

    return {
        "events": events,
        "next_seq": next_seq,
        "current_seq": current_seq,
        "has_more": has_more,
        "server_now": server_now.isoformat(),
    }


# ---- Push ----------------------------------------------------------------


def _audit_metadata(
    *,
    ctx: SyncContext,
    mutation_id: str,
    client_updated_at: datetime,
    conflict: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    return {
        "channel": "desktop_sync",
        "device_id": str(ctx.device_id),
        "mutation_id": mutation_id,
        "client_updated_at": client_updated_at.isoformat(),
        "conflict": conflict,
    }


async def _record_no_taken(
    db: AsyncSession, owner_id: uuid.UUID, record_no: str, exclude_id: Optional[uuid.UUID] = None
) -> bool:
    stmt = select(func.count()).select_from(Patient).where(
        Patient.owner_id == owner_id,
        Patient.record_no == record_no,
        Patient.deleted_at.is_(None),
    )
    if exclude_id is not None:
        stmt = stmt.where(Patient.id != exclude_id)
    return int((await db.execute(stmt)).scalar_one()) > 0


async def _server_changed_patient_fields(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    patient_id: uuid.UUID,
    base_version: Optional[int],
    candidate_fields: set[str],
) -> set[str]:
    """Identify fields modified on the server since base_version using sync_changelog.

    Falls back conservatively to all candidate_fields if base_version is None
    or if changelog history for base_version+1 is no longer intact.
    """
    if base_version is None:
        return set(candidate_fields)
    rows = (
        await db.scalars(
            select(SyncChangelog).where(
                SyncChangelog.owner_id == owner_id,
                SyncChangelog.entity_type == "patient",
                SyncChangelog.entity_id == patient_id,
                SyncChangelog.entity_version > base_version,
            )
        )
    ).all()
    if not rows:
        return set(candidate_fields)
    seen_versions = {int(r.entity_version) for r in rows}
    if (base_version + 1) not in seen_versions:
        # Changelog might have been pruned/compacted past base_version+1; be conservative.
        return set(candidate_fields)
    changed: set[str] = set()
    for r in rows:
        if r.op == "delete":
            return set(candidate_fields)
        if r.changed_fields:
            for k in r.changed_fields:
                if k != "updated_at":
                    changed.add(k)
    return changed


async def _save_chart_conflict_copy(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    original: Chart,
    copy_data: dict[str, Any],
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    winner: str,
    resolution: str,
    request: Optional[Request],
) -> tuple[Chart, int]:
    copy_id = _conflict_copy_id(ctx.owner_id, ctx.device_id, mutation_id)
    copy_chart = Chart(
        id=copy_id,
        owner_id=ctx.owner_id,
        patient_id=original.patient_id,
        chart_date=copy_data["chart_date"],
        data=copy.deepcopy(copy_data["data"] if copy_data.get("data") is not None else {}),
        bone_loss_percent=copy_data.get("bone_loss_percent"),
        smoking=copy_data.get("smoking") or "",
        smoking_cigs_per_day=copy_data.get("smoking_cigs_per_day"),
        systemic=copy_data.get("systemic") or "",
        hba1c=copy_data.get("hba1c"),
        visible_items=copy.deepcopy(copy_data.get("visible_items")),
        conflict_of_id=original.id,
        version=1,
        server_seq=0,
        created_at=server_now,
        updated_at=server_now,
        deleted_at=None,
    )
    db.add(copy_chart)
    await db.flush()
    copy_seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="chart",
        entity_id=copy_chart.id,
        op="upsert",
        entity_version=1,
        changed_fields=chart_fields(copy_chart, include_updated_at=True),
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
        is_conflict_copy=True,
    )
    copy_chart.server_seq = copy_seq
    await db.flush()

    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="chart",
            entity_id=copy_chart.id,
            action="chart.create",
            patient_id=copy_chart.patient_id,
            chart_id=copy_chart.id,
            summary="桌面同步保存检查表冲突副本",
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict={
                    "winner": winner,
                    "resolution": resolution,
                    "conflict_of_id": str(original.id),
                },
            ),
            new_version=1,
            request=request,
        )
    return copy_chart, copy_seq


def _chart_snapshot_for_copy(chart: Chart) -> dict[str, Any]:
    return {
        "chart_date": chart.chart_date,
        "data": copy.deepcopy(chart.data if chart.data is not None else {}),
        "bone_loss_percent": chart.bone_loss_percent,
        "smoking": chart.smoking or "",
        "smoking_cigs_per_day": chart.smoking_cigs_per_day,
        "systemic": chart.systemic or "",
        "hba1c": chart.hba1c,
        "visible_items": copy.deepcopy(chart.visible_items),
    }


def _overlay_chart_copy_data(
    original: Chart, validated: dict[str, Any], *, base_version: Optional[int]
) -> dict[str, Any]:
    if base_version is None:
        return {
            "chart_date": validated.get("chart_date", original.chart_date),
            "data": copy.deepcopy(validated.get("data", {})),
            "bone_loss_percent": validated.get("bone_loss_percent", None),
            "smoking": validated.get("smoking", ""),
            "smoking_cigs_per_day": validated.get("smoking_cigs_per_day", None),
            "systemic": validated.get("systemic", ""),
            "hba1c": validated.get("hba1c", None),
            "visible_items": copy.deepcopy(validated.get("visible_items", None)),
        }
    base = _chart_snapshot_for_copy(original)
    for k in (
        "chart_date",
        "data",
        "bone_loss_percent",
        "smoking",
        "smoking_cigs_per_day",
        "systemic",
        "hba1c",
        "visible_items",
    ):
        if k in validated:
            base[k] = copy.deepcopy(validated[k])
    return base


async def _cascade_delete_patient(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    patient: Patient,
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    conflict: Optional[dict[str, Any]],
    request: Optional[Request],
) -> tuple[int, int]:
    patient.deleted_at = server_now
    patient.version = int(patient.version or 1) + 1
    patient.updated_at = server_now
    p_seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="patient",
        entity_id=patient.id,
        op="delete",
        entity_version=patient.version,
        changed_fields=None,
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
    )
    patient.server_seq = p_seq

    deleted_views = await cascade_delete_patient_merged_views(
        db,
        owner_id=ctx.owner_id,
        user=ctx.user,
        patient_id=patient.id,
        now=server_now,
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
        audit_metadata={
            **_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict=conflict,
            ),
            "cascaded_from_patient": str(patient.id),
        },
        request=request,
    )

    active_charts = list(
        (
            await db.scalars(
                select(Chart)
                .where(
                    Chart.owner_id == ctx.owner_id,
                    Chart.patient_id == patient.id,
                    Chart.deleted_at.is_(None),
                )
                .with_for_update()
            )
        ).all()
    )
    for ch in active_charts:
        ch.deleted_at = server_now
        ch.version = int(ch.version or 1) + 1
        ch.updated_at = server_now
        ch_seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="chart",
            entity_id=ch.id,
            op="delete",
            entity_version=ch.version,
            changed_fields=None,
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        ch.server_seq = ch_seq

    lock = await db.get(PatientEditLock, patient.id)
    if lock is not None:
        await db.delete(lock)

    await db.flush()

    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="patient",
            entity_id=patient.id,
            action="patient.delete",
            patient_id=patient.id,
            summary=summarize("patient.delete", [], patient.record_no),
            metadata={
                **_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict=conflict,
                ),
                "chart_count": len(active_charts),
                "merged_view_count": len(deleted_views),
            },
            new_version=patient.version,
            request=request,
        )
        for ch in active_charts:
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="chart",
                entity_id=ch.id,
                action="chart.delete",
                patient_id=patient.id,
                chart_id=ch.id,
                summary=summarize("chart.delete", [], patient.record_no),
                metadata={
                    **_audit_metadata(
                        ctx=ctx,
                        mutation_id=mutation_id,
                        client_updated_at=client_updated_at,
                        conflict=conflict,
                    ),
                    "cascaded_from_patient": str(patient.id),
                },
                new_version=ch.version,
                request=request,
            )

    return int(patient.version), int(p_seq)


# ---- Entity handlers -----------------------------------------------------


async def _apply_patient_mutation(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    entity_id: uuid.UUID,
    op: str,
    base_version: Optional[int],
    patch: dict[str, Any],
    mutation_id: str,
    client_updated_at: datetime,
    client_sent_at: datetime,
    server_now: datetime,
    request: Optional[Request],
) -> dict[str, Any]:
    existing = await db.scalar(
        select(Patient).where(Patient.id == entity_id).with_for_update()
    )

    if op == "delete":
        if existing is None or existing.owner_id != ctx.owner_id:
            # Treat cross-owner UUID as nonexistent without leaking existence.
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "patient",
                "entity_id": str(entity_id),
                "new_version": None,
                "assigned_seq": None,
            }
        if base_version is not None and base_version > int(existing.version or 1):
            raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")
        if existing.deleted_at is not None:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "patient",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
            }
        if base_version is not None and base_version == int(existing.version or 1):
            new_ver, new_seq = await _cascade_delete_patient(
                db,
                ctx=ctx,
                patient=existing,
                mutation_id=mutation_id,
                server_now=server_now,
                client_updated_at=client_updated_at,
                conflict=None,
                request=request,
            )
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "patient",
                "entity_id": str(existing.id),
                "new_version": new_ver,
                "assigned_seq": new_seq,
            }

        # Delete conflict: server has newer/unseen edit (base_version is None or < version)
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "patient",
                "entity_id": str(existing.id),
                "winner": "edit",
                "resolution": "kept_edit",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_patient_row(existing),
            }
        conflict_info = {"winner": "delete", "resolution": "deleted"}
        new_ver, new_seq = await _cascade_delete_patient(
            db,
            ctx=ctx,
            patient=existing,
            mutation_id=mutation_id,
            server_now=server_now,
            client_updated_at=client_updated_at,
            conflict=conflict_info,
            request=request,
        )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "patient",
            "entity_id": str(existing.id),
            "winner": "delete",
            "resolution": "deleted",
            "new_version": new_ver,
            "assigned_seq": new_seq,
            "server_row": _serialize_patient_row(existing),
        }

    # op == "upsert"
    if existing is not None and existing.owner_id != ctx.owner_id:
        raise _RejectMutation("OWNER_MISMATCH", "实体标识不可用")

    if existing is None:
        validated = _validate_patient_patch(patch, is_create=True)
        if await _record_no_taken(db, ctx.owner_id, validated["record_no"]):
            raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
        patient = Patient(
            id=entity_id,
            owner_id=ctx.owner_id,
            record_no=validated["record_no"],
            name=validated["name"],
            gender=validated.get("gender", ""),
            birth_date=validated.get("birth_date", ""),
            phone=validated.get("phone", ""),
            id_card=validated.get("id_card", ""),
            version=1,
            server_seq=0,
            created_at=server_now,
            updated_at=server_now,
            deleted_at=None,
        )
        db.add(patient)
        try:
            await db.flush()
        except IntegrityError:
            raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="patient",
            entity_id=patient.id,
            op="upsert",
            entity_version=1,
            changed_fields=patient_fields(patient, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        patient.server_seq = seq
        await db.flush()
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="patient",
                entity_id=patient.id,
                action="patient.create",
                patient_id=patient.id,
                summary=summarize("patient.create", [], patient.record_no),
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict=None,
                ),
                new_version=1,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "patient",
            "entity_id": str(patient.id),
            "new_version": 1,
            "assigned_seq": seq,
        }

    # Existing patient owned by ctx.owner_id
    if base_version is not None and base_version > int(existing.version or 1):
        raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")

    validated = _validate_patient_patch(patch, is_create=False)

    # No-op shortcut when not soft-deleted and all patch values already match.
    if existing.deleted_at is None and _patient_patch_matches_row(existing, validated):
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "patient",
            "entity_id": str(existing.id),
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
        }

    # Edit vs Delete conflict
    if existing.deleted_at is not None:
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "patient",
                "entity_id": str(existing.id),
                "winner": "delete",
                "resolution": "kept_delete",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_patient_row(existing),
            }
        # Restore patient & apply patch
        before_audit = patient_state(existing)
        new_rec = validated.get("record_no", existing.record_no)
        if await _record_no_taken(db, ctx.owner_id, new_rec, exclude_id=existing.id):
            raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
        for k, v in validated.items():
            setattr(existing, k, v)
        existing.deleted_at = None
        base_ver = int(existing.version or 1)
        existing.version = base_ver + 1
        existing.updated_at = server_now
        try:
            await db.flush()
        except IntegrityError:
            raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="patient",
            entity_id=existing.id,
            op="upsert",
            entity_version=existing.version,
            changed_fields=patient_fields(existing, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        audit_changes = diff_patient(before_audit, patient_state(existing))
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="patient",
                entity_id=existing.id,
                action="patient.update",
                patient_id=existing.id,
                summary=summarize("patient.update", audit_changes, existing.record_no),
                changes=audit_changes,
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict={"winner": "edit", "resolution": "restored_from_delete"},
                ),
                base_version=base_ver,
                new_version=existing.version,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "patient",
            "entity_id": str(existing.id),
            "winner": "edit",
            "resolution": "restored_from_delete",
            "new_version": existing.version,
            "assigned_seq": seq,
            "server_row": _serialize_patient_row(existing),
        }

    # Normal update (base_version == existing.version)
    if base_version is not None and base_version == int(existing.version or 1):
        if "record_no" in validated and validated["record_no"] != existing.record_no:
            if await _record_no_taken(db, ctx.owner_id, validated["record_no"], exclude_id=existing.id):
                raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
        before_sync = patient_fields(existing)
        before_audit = patient_state(existing)
        for k, v in validated.items():
            setattr(existing, k, v)
        after_sync = patient_fields(existing)
        changed = diff_patient_fields(before_sync, after_sync, updated_at=server_now)
        if not changed:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "patient",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
            }
        base_ver = int(existing.version or 1)
        existing.version = base_ver + 1
        existing.updated_at = server_now
        try:
            await db.flush()
        except IntegrityError:
            raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="patient",
            entity_id=existing.id,
            op="upsert",
            entity_version=existing.version,
            changed_fields=changed,
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        audit_changes = diff_patient(before_audit, patient_state(existing))
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="patient",
                entity_id=existing.id,
                action="patient.update",
                patient_id=existing.id,
                summary=summarize("patient.update", audit_changes, existing.record_no),
                changes=audit_changes,
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict=None,
                ),
                base_version=base_ver,
                new_version=existing.version,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "patient",
            "entity_id": str(existing.id),
            "new_version": existing.version,
            "assigned_seq": seq,
        }

    # Field-level merge conflict (base_version is None or base_version < existing.version)
    client_wins = _compute_client_wins(
        server_now=server_now,
        client_sent_at=client_sent_at,
        client_updated_at=client_updated_at,
        server_updated_at=existing.updated_at,
    )
    server_changed = await _server_changed_patient_fields(
        db,
        owner_id=ctx.owner_id,
        patient_id=existing.id,
        base_version=base_version,
        candidate_fields=set(validated.keys()),
    )

    conflict_fields: list[str] = []
    merged_updates: dict[str, Any] = {}
    for k, client_val in validated.items():
        server_val = getattr(existing, k) or ""
        if server_val == client_val:
            continue
        if k not in server_changed:
            merged_updates[k] = client_val
        else:
            conflict_fields.append(k)
            if client_wins:
                merged_updates[k] = client_val

    conflict_fields.sort()
    winner = (
        ("client" if client_wins else "server") if conflict_fields else "merged"
    )

    if not merged_updates:
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "patient",
            "entity_id": str(existing.id),
            "winner": winner,
            "resolution": "field_merged",
            "conflict_fields": conflict_fields,
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
            "server_row": _serialize_patient_row(existing),
        }

    if "record_no" in merged_updates and merged_updates["record_no"] != existing.record_no:
        if await _record_no_taken(
            db, ctx.owner_id, merged_updates["record_no"], exclude_id=existing.id
        ):
            raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")

    before_sync = patient_fields(existing)
    before_audit = patient_state(existing)
    for k, v in merged_updates.items():
        setattr(existing, k, v)
    after_sync = patient_fields(existing)
    changed = diff_patient_fields(before_sync, after_sync, updated_at=server_now)
    base_ver = int(existing.version or 1)
    existing.version = base_ver + 1
    existing.updated_at = server_now
    try:
        await db.flush()
    except IntegrityError:
        raise _RejectMutation("RECORD_NO_TAKEN", "病历号已被使用")
    seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="patient",
        entity_id=existing.id,
        op="upsert",
        entity_version=existing.version,
        changed_fields=changed,
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
    )
    existing.server_seq = seq
    await db.flush()
    audit_changes = diff_patient(before_audit, patient_state(existing))
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="patient",
            entity_id=existing.id,
            action="patient.update",
            patient_id=existing.id,
            summary=summarize("patient.update", audit_changes, existing.record_no),
            changes=audit_changes,
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict={
                    "winner": winner,
                    "resolution": "field_merged",
                    "conflict_fields": conflict_fields,
                },
            ),
            base_version=base_ver,
            new_version=existing.version,
            request=request,
        )
    return {
        "mutation_id": mutation_id,
        "status": "conflict_resolved",
        "entity_type": "patient",
        "entity_id": str(existing.id),
        "winner": winner,
        "resolution": "field_merged",
        "conflict_fields": conflict_fields,
        "new_version": existing.version,
        "assigned_seq": seq,
        "server_row": _serialize_patient_row(existing),
    }


async def _apply_chart_mutation(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    entity_id: uuid.UUID,
    op: str,
    base_version: Optional[int],
    patch: dict[str, Any],
    mutation_id: str,
    client_updated_at: datetime,
    client_sent_at: datetime,
    server_now: datetime,
    request: Optional[Request],
) -> dict[str, Any]:
    existing = await db.scalar(select(Chart).where(Chart.id == entity_id).with_for_update())

    if op == "delete":
        if existing is None or existing.owner_id != ctx.owner_id:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "chart",
                "entity_id": str(entity_id),
                "new_version": None,
                "assigned_seq": None,
            }
        if base_version is not None and base_version > int(existing.version or 1):
            raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")
        if existing.deleted_at is not None:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "chart",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
            }
        # Normal delete (base_version == version)
        if base_version is not None and base_version == int(existing.version or 1):
            demoted_ids = await _demote_views_using_chart(
                db, ctx=ctx, chart=existing, mutation_id=mutation_id,
                server_now=server_now, client_updated_at=client_updated_at,
                request=request,
            )
            base_ver = int(existing.version or 1)
            existing.deleted_at = server_now
            existing.version = base_ver + 1
            existing.updated_at = server_now
            seq = await append_changelog(
                db,
                owner_id=ctx.owner_id,
                entity_type="chart",
                entity_id=existing.id,
                op="delete",
                entity_version=existing.version,
                changed_fields=None,
                actor_user_id=ctx.user.id,
                source_device_id=ctx.device_id,
                client_mutation_id=mutation_id,
            )
            existing.server_seq = seq
            await db.flush()
            async with safe_audit(db):
                await record_event(
                    db,
                    owner_id=ctx.owner_id,
                    user=ctx.user,
                    entity_type="chart",
                    entity_id=existing.id,
                    action="chart.delete",
                    patient_id=existing.patient_id,
                    chart_id=existing.id,
                    summary=summarize("chart.delete", []),
                    metadata=_audit_metadata(
                        ctx=ctx,
                        mutation_id=mutation_id,
                        client_updated_at=client_updated_at,
                        conflict=None,
                    ),
                    base_version=base_ver,
                    new_version=existing.version,
                    request=request,
                )
            result = {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "chart",
                "entity_id": str(existing.id),
                "new_version": existing.version,
                "assigned_seq": seq,
            }
            if demoted_ids:
                result["demoted_merged_view_ids"] = demoted_ids
            return result

        # Delete conflict vs active server chart
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            # Server edit is newer -> keep chart alive
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "chart",
                "entity_id": str(existing.id),
                "winner": "edit",
                "resolution": "restored_from_delete",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_chart_row(existing),
            }
        # Delete is newer -> preserve server's chart content in conflict copy, then soft-delete original
        copy_chart, copy_seq = await _save_chart_conflict_copy(
            db,
            ctx=ctx,
            original=existing,
            copy_data=_chart_snapshot_for_copy(existing),
            mutation_id=mutation_id,
            server_now=server_now,
            client_updated_at=client_updated_at,
            winner="delete",
            resolution="copy_saved",
            request=request,
        )
        demoted_ids = await _demote_views_using_chart(
            db, ctx=ctx, chart=existing, mutation_id=mutation_id,
            server_now=server_now, client_updated_at=client_updated_at,
            request=request,
        )
        base_ver = int(existing.version or 1)
        existing.deleted_at = server_now
        existing.version = base_ver + 1
        existing.updated_at = server_now
        del_seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="chart",
            entity_id=existing.id,
            op="delete",
            entity_version=existing.version,
            changed_fields=None,
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = del_seq
        await db.flush()
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="chart",
                entity_id=existing.id,
                action="chart.delete",
                patient_id=existing.patient_id,
                chart_id=existing.id,
                summary=summarize("chart.delete", []),
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict={
                        "winner": "delete",
                        "resolution": "copy_saved",
                        "copy_entity_id": str(copy_chart.id),
                    },
                ),
                base_version=base_ver,
                new_version=existing.version,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "chart",
            "entity_id": str(existing.id),
            "winner": "delete",
            "resolution": "copy_saved",
            "new_version": existing.version,
            "assigned_seq": del_seq,
            "copy_entity_id": str(copy_chart.id),
            "copy_assigned_seq": copy_seq,
            "demoted_merged_view_ids": demoted_ids,
            "server_row": _serialize_chart_row(existing),
        }

    # op == "upsert"
    if existing is not None and existing.owner_id != ctx.owner_id:
        raise _RejectMutation("OWNER_MISMATCH", "实体标识不可用")

    if existing is None:
        validated = _validate_chart_patch(patch, is_create=True)
        parent = await db.scalar(
            select(Patient).where(
                Patient.id == validated["patient_id"],
                Patient.owner_id == ctx.owner_id,
                Patient.deleted_at.is_(None),
            )
        )
        if parent is None:
            raise _RejectMutation("PARENT_PATIENT_MISSING", "关联患者不存在或已删除")
        chart = Chart(
            id=entity_id,
            owner_id=ctx.owner_id,
            patient_id=validated["patient_id"],
            chart_date=validated["chart_date"],
            data=copy.deepcopy(validated.get("data", {})),
            bone_loss_percent=validated.get("bone_loss_percent", None),
            smoking=validated.get("smoking", ""),
            smoking_cigs_per_day=validated.get("smoking_cigs_per_day", None),
            systemic=validated.get("systemic", ""),
            hba1c=validated.get("hba1c", None),
            visible_items=copy.deepcopy(validated.get("visible_items", None)),
            conflict_of_id=None,
            version=1,
            server_seq=0,
            created_at=server_now,
            updated_at=server_now,
            deleted_at=None,
        )
        db.add(chart)
        await db.flush()
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="chart",
            entity_id=chart.id,
            op="upsert",
            entity_version=1,
            changed_fields=chart_fields(chart, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        chart.server_seq = seq
        parent.updated_at = server_now
        await db.flush()
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="chart",
                entity_id=chart.id,
                action="chart.create",
                patient_id=chart.patient_id,
                chart_id=chart.id,
                summary=summarize("chart.create", [], parent.record_no),
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict=None,
                ),
                new_version=1,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "chart",
            "entity_id": str(chart.id),
            "new_version": 1,
            "assigned_seq": seq,
        }

    # Existing chart owned by ctx.owner_id
    if base_version is not None and base_version > int(existing.version or 1):
        raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")

    validated = _validate_chart_patch(patch, is_create=False)
    if "patient_id" in validated:
        if validated["patient_id"] != existing.patient_id:
            raise _RejectMutation("IMMUTABLE_FIELD", "不允许修改检查表所属 patient_id")
        # Same patient_id is silently ignored on update.
        validated.pop("patient_id")

    # No-op shortcut when not deleted and all patch values already match.
    if existing.deleted_at is None and _chart_patch_matches_row(existing, validated):
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "chart",
            "entity_id": str(existing.id),
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
        }

    # Edit vs Delete conflict (server chart is soft-deleted)
    if existing.deleted_at is not None:
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            # Delete is newer -> keep original soft-deleted, save client edit as copy
            copy_data = _overlay_chart_copy_data(existing, validated, base_version=base_version)
            copy_chart, copy_seq = await _save_chart_conflict_copy(
                db,
                ctx=ctx,
                original=existing,
                copy_data=copy_data,
                mutation_id=mutation_id,
                server_now=server_now,
                client_updated_at=client_updated_at,
                winner="delete",
                resolution="copy_saved",
                request=request,
            )
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "chart",
                "entity_id": str(existing.id),
                "winner": "delete",
                "resolution": "copy_saved",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "copy_entity_id": str(copy_chart.id),
                "copy_assigned_seq": copy_seq,
                "server_row": _serialize_chart_row(existing),
            }
        # Edit is newer -> restore original row with updated fields
        before_audit = chart_state(existing)
        for k, v in validated.items():
            if k == "data":
                setattr(existing, k, preserve_optional_metric_fields(existing.data, copy.deepcopy(v)))
            else:
                setattr(existing, k, copy.deepcopy(v) if k == "visible_items" else v)
        existing.deleted_at = None
        base_ver = int(existing.version or 1)
        existing.version = base_ver + 1
        existing.updated_at = server_now
        await db.flush()
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="chart",
            entity_id=existing.id,
            op="upsert",
            entity_version=existing.version,
            changed_fields=chart_fields(existing, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        audit_changes = diff_chart_states(before_audit, chart_state(existing))
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="chart",
                entity_id=existing.id,
                action="chart.update",
                patient_id=existing.patient_id,
                chart_id=existing.id,
                summary=summarize("chart.update", audit_changes),
                changes=audit_changes,
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict={"winner": "edit", "resolution": "restored_from_delete"},
                ),
                base_version=base_ver,
                new_version=existing.version,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "chart",
            "entity_id": str(existing.id),
            "winner": "edit",
            "resolution": "restored_from_delete",
            "new_version": existing.version,
            "assigned_seq": seq,
            "server_row": _serialize_chart_row(existing),
        }

    # Normal update (base_version == existing.version)
    if base_version is not None and base_version == int(existing.version or 1):
        before_sync = chart_fields(existing)
        before_audit = chart_state(existing)
        for k, v in validated.items():
            if k == "data":
                setattr(existing, k, preserve_optional_metric_fields(existing.data, copy.deepcopy(v)))
            else:
                setattr(existing, k, copy.deepcopy(v) if k == "visible_items" else v)
        after_sync = chart_fields(existing)
        changed = diff_chart_fields(before_sync, after_sync, updated_at=server_now)
        if not changed:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "chart",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
            }
        base_ver = int(existing.version or 1)
        existing.version = base_ver + 1
        existing.updated_at = server_now
        await db.flush()
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="chart",
            entity_id=existing.id,
            op="upsert",
            entity_version=existing.version,
            changed_fields=changed,
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        audit_changes = diff_chart_states(before_audit, chart_state(existing))
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="chart",
                entity_id=existing.id,
                action="chart.update",
                patient_id=existing.patient_id,
                chart_id=existing.id,
                summary=summarize("chart.update", audit_changes),
                changes=audit_changes,
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict=None,
                ),
                base_version=base_ver,
                new_version=existing.version,
                request=request,
            )
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "chart",
            "entity_id": str(existing.id),
            "new_version": existing.version,
            "assigned_seq": seq,
        }

    # Update vs Update conflict (base_version is None or base_version < existing.version)
    client_wins = _compute_client_wins(
        server_now=server_now,
        client_sent_at=client_sent_at,
        client_updated_at=client_updated_at,
        server_updated_at=existing.updated_at,
    )
    if not client_wins:
        # Server wins -> original stays intact, client version saved as conflict copy
        copy_data = _overlay_chart_copy_data(existing, validated, base_version=base_version)
        copy_chart, copy_seq = await _save_chart_conflict_copy(
            db,
            ctx=ctx,
            original=existing,
            copy_data=copy_data,
            mutation_id=mutation_id,
            server_now=server_now,
            client_updated_at=client_updated_at,
            winner="server",
            resolution="copy_saved",
            request=request,
        )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "chart",
            "entity_id": str(existing.id),
            "winner": "server",
            "resolution": "copy_saved",
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
            "copy_entity_id": str(copy_chart.id),
            "copy_assigned_seq": copy_seq,
            "server_row": _serialize_chart_row(existing),
        }

    # Client wins -> old server snapshot saved as conflict copy, then original updated
    copy_chart, copy_seq = await _save_chart_conflict_copy(
        db,
        ctx=ctx,
        original=existing,
        copy_data=_chart_snapshot_for_copy(existing),
        mutation_id=mutation_id,
        server_now=server_now,
        client_updated_at=client_updated_at,
        winner="client",
        resolution="copy_saved",
        request=request,
    )
    before_sync = chart_fields(existing)
    before_audit = chart_state(existing)
    for k, v in validated.items():
        if k == "data":
            setattr(existing, k, preserve_optional_metric_fields(existing.data, copy.deepcopy(v)))
        else:
            setattr(existing, k, copy.deepcopy(v) if k == "visible_items" else v)
    after_sync = chart_fields(existing)
    changed = diff_chart_fields(before_sync, after_sync, updated_at=server_now)
    base_ver = int(existing.version or 1)
    existing.version = base_ver + 1
    existing.updated_at = server_now
    await db.flush()
    orig_seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="chart",
        entity_id=existing.id,
        op="upsert",
        entity_version=existing.version,
        changed_fields=changed,
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
    )
    existing.server_seq = orig_seq
    await db.flush()
    audit_changes = diff_chart_states(before_audit, chart_state(existing))
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="chart",
            entity_id=existing.id,
            action="chart.update",
            patient_id=existing.patient_id,
            chart_id=existing.id,
            summary=summarize("chart.update", audit_changes),
            changes=audit_changes,
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict={
                    "winner": "client",
                    "resolution": "copy_saved",
                    "copy_entity_id": str(copy_chart.id),
                },
            ),
            base_version=base_ver,
            new_version=existing.version,
            request=request,
        )
    return {
        "mutation_id": mutation_id,
        "status": "conflict_resolved",
        "entity_type": "chart",
        "entity_id": str(existing.id),
        "winner": "client",
        "resolution": "copy_saved",
        "new_version": existing.version,
        "assigned_seq": orig_seq,
        "copy_entity_id": str(copy_chart.id),
        "copy_assigned_seq": copy_seq,
        "server_row": _serialize_chart_row(existing),
    }


# ---- Merged-view sync ----------------------------------------------------
# Offline collisions never reject (a rejected mutation is permanent and
# would strand the client's queue): the losing proposal is stored as a
# non-active conflict copy (conflict_of_id set) and reported as
# conflict_resolved/copy_saved, mirroring chart conflict copies.


async def _save_merged_view_conflict_copy(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    state: dict[str, Any],
    conflict_of_id: uuid.UUID,
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    winner: str,
    resolution: str,
    request: Optional[Request],
    copy_id: Optional[uuid.UUID] = None,
) -> tuple[MergedView, int]:
    copy_id = copy_id or _conflict_copy_id(ctx.owner_id, ctx.device_id, mutation_id)
    existing_copy = await db.get(MergedView, copy_id)
    if existing_copy is not None and existing_copy.owner_id == ctx.owner_id:
        return existing_copy, int(existing_copy.server_seq or 0)
    copy_view = MergedView(
        id=copy_id,
        owner_id=ctx.owner_id,
        patient_id=state["patient_id"],
        source_ids=list(state["source_ids"]),
        display_date=state["display_date"],
        strategy=state["strategy"],
        resolutions=copy.deepcopy(state["resolutions"]),
        conflict_of_id=conflict_of_id,
        version=1,
        server_seq=0,
        created_at=server_now,
        updated_at=server_now,
        deleted_at=None,
    )
    db.add(copy_view)
    await db.flush()
    copy_seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="merged_view",
        entity_id=copy_view.id,
        op="upsert",
        entity_version=1,
        changed_fields=merged_view_fields(copy_view, include_updated_at=True),
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
        is_conflict_copy=True,
    )
    copy_view.server_seq = copy_seq
    await db.flush()
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="merged_view",
            entity_id=copy_view.id,
            action="merged_view.create",
            patient_id=copy_view.patient_id,
            summary="桌面同步保存合并视图冲突副本",
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict={
                    "winner": winner,
                    "resolution": resolution,
                    "conflict_of_id": str(conflict_of_id),
                },
            ),
            new_version=1,
            request=request,
        )
    return copy_view, copy_seq


async def _demote_merged_view(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    view: MergedView,
    conflict_of_id: uuid.UUID,
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    winner: str,
    resolution: str,
    request: Optional[Request],
) -> int:
    """Turn an active view into a non-active conflict copy in place."""
    before = merged_view_state(view)
    base_ver = int(view.version or 1)
    view.conflict_of_id = conflict_of_id
    view.version = base_ver + 1
    view.updated_at = server_now
    await db.flush()
    seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="merged_view",
        entity_id=view.id,
        op="upsert",
        entity_version=view.version,
        changed_fields=merged_view_fields(view, include_updated_at=True),
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
        is_conflict_copy=True,
    )
    view.server_seq = seq
    await db.flush()
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="merged_view",
            entity_id=view.id,
            action="merged_view.update",
            patient_id=view.patient_id,
            summary="桌面同步将合并视图转为冲突副本",
            changes=diff_merged_view_states(before, merged_view_state(view)),
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict={
                    "winner": winner,
                    "resolution": resolution,
                    "conflict_of_id": str(conflict_of_id),
                },
            ),
            base_version=base_ver,
            new_version=view.version,
            request=request,
        )
    return seq


async def _demote_views_using_chart(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    chart: Chart,
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    request: Optional[Request],
) -> list[str]:
    """Offline source-chart delete wins over active merged views: the
    views become non-active conflict copies instead of zombies.
    (Online REST chart delete is refused with 409 instead.)"""
    demoted: list[str] = []
    for view in await views_using_chart(
        db, ctx.owner_id, chart.patient_id, chart.id
    ):
        await _demote_merged_view(
            db,
            ctx=ctx,
            view=view,
            conflict_of_id=view.id,
            mutation_id=mutation_id,
            server_now=server_now,
            client_updated_at=client_updated_at,
            winner="delete",
            resolution="source_deleted",
            request=request,
        )
        demoted.append(str(view.id))
    return demoted


async def _merged_domain_problem(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    patient: Patient,
    state: dict[str, Any],
    exclude_id: Optional[uuid.UUID],
) -> tuple[Optional[str], list[MergedView]]:
    """None when the proposal can be active; else ('source'|'collision',
    conflicting active views)."""
    if patient.deleted_at is not None:
        return "source", []
    try:
        await check_source_charts(
            db, ctx.owner_id, patient.id, list(state["source_ids"])
        )
    except MergedViewError:
        return "source", []
    conflicts = await conflicting_active_views(
        db,
        ctx.owner_id,
        patient.id,
        list(state["source_ids"]),
        exclude_id=exclude_id,
    )
    if conflicts:
        return "collision", conflicts
    return None, []


def _incoming_wins_over(
    *,
    effective_ts: datetime,
    entity_id: uuid.UUID,
    conflicts: list[MergedView],
) -> bool:
    """Deterministic same-source arbitration: newer updated_at wins,
    ties break on the larger entity id (lexicographic)."""
    for view in conflicts:
        server_ts = _as_utc(view.updated_at)
        if effective_ts > server_ts:
            continue
        if effective_ts == server_ts and str(entity_id) > str(view.id):
            continue
        return False
    return True


async def _apply_merged_state(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    view: MergedView,
    state: dict[str, Any],
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    conflict: Optional[dict[str, Any]],
    request: Optional[Request],
    full_fields: bool = False,
) -> int:
    before_sync = merged_view_fields(view)
    before_audit = merged_view_state(view)
    base_ver = int(view.version or 1)
    view.source_ids = list(state["source_ids"])
    view.display_date = state["display_date"]
    view.strategy = state["strategy"]
    view.resolutions = copy.deepcopy(state["resolutions"])
    view.deleted_at = None
    view.version = base_ver + 1
    view.updated_at = server_now
    await db.flush()
    changed = (
        merged_view_fields(view, include_updated_at=True)
        if full_fields
        else diff_merged_view_fields(
            before_sync, merged_view_fields(view), updated_at=server_now
        )
    )
    seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="merged_view",
        entity_id=view.id,
        op="upsert",
        entity_version=view.version,
        changed_fields=changed,
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
        is_conflict_copy=view.conflict_of_id is not None,
    )
    view.server_seq = seq
    await db.flush()
    changes = diff_merged_view_states(before_audit, merged_view_state(view))
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="merged_view",
            entity_id=view.id,
            action="merged_view.update",
            patient_id=view.patient_id,
            summary=summarize("merged_view.update", changes),
            changes=changes,
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict=conflict,
            ),
            base_version=base_ver,
            new_version=view.version,
            request=request,
        )
    return seq


async def _delete_merged_view_row(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    view: MergedView,
    mutation_id: str,
    server_now: datetime,
    client_updated_at: datetime,
    conflict: Optional[dict[str, Any]],
    request: Optional[Request],
) -> int:
    base_ver = int(view.version or 1)
    view.deleted_at = server_now
    view.version = base_ver + 1
    view.updated_at = server_now
    seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="merged_view",
        entity_id=view.id,
        op="delete",
        entity_version=view.version,
        changed_fields=None,
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
    )
    view.server_seq = seq
    await db.flush()
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=ctx.owner_id,
            user=ctx.user,
            entity_type="merged_view",
            entity_id=view.id,
            action="merged_view.delete",
            patient_id=view.patient_id,
            summary=summarize("merged_view.delete", []),
            metadata=_audit_metadata(
                ctx=ctx,
                mutation_id=mutation_id,
                client_updated_at=client_updated_at,
                conflict=conflict,
            ),
            base_version=base_ver,
            new_version=view.version,
            request=request,
        )
    return seq


async def _apply_merged_view_mutation(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    entity_id: uuid.UUID,
    op: str,
    base_version: Optional[int],
    patch: dict[str, Any],
    mutation_id: str,
    client_updated_at: datetime,
    client_sent_at: datetime,
    server_now: datetime,
    request: Optional[Request],
) -> dict[str, Any]:
    existing = await db.scalar(
        select(MergedView).where(MergedView.id == entity_id).with_for_update()
    )

    if op == "delete":
        if existing is None or existing.owner_id != ctx.owner_id:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "merged_view",
                "entity_id": str(entity_id),
                "new_version": None,
                "assigned_seq": None,
            }
        if base_version is not None and base_version > int(existing.version or 1):
            raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")
        if existing.deleted_at is not None:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
            }
        if base_version is not None and base_version == int(existing.version or 1):
            seq = await _delete_merged_view_row(
                db, ctx=ctx, view=existing, mutation_id=mutation_id,
                server_now=server_now, client_updated_at=client_updated_at,
                conflict=None, request=request,
            )
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": seq,
            }
        # Delete vs newer server edit.
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "winner": "edit",
                "resolution": "kept_edit",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_merged_view_row(existing),
            }
        copy_view, copy_seq = await _save_merged_view_conflict_copy(
            db, ctx=ctx, state=_merged_view_state_of(existing),
            conflict_of_id=existing.id, mutation_id=mutation_id,
            server_now=server_now, client_updated_at=client_updated_at,
            winner="delete", resolution="copy_saved", request=request,
        )
        seq = await _delete_merged_view_row(
            db, ctx=ctx, view=existing, mutation_id=mutation_id,
            server_now=server_now, client_updated_at=client_updated_at,
            conflict={
                "winner": "delete",
                "resolution": "copy_saved",
                "copy_entity_id": str(copy_view.id),
            },
            request=request,
        )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "merged_view",
            "entity_id": str(existing.id),
            "winner": "delete",
            "resolution": "copy_saved",
            "new_version": int(existing.version or 1),
            "assigned_seq": seq,
            "copy_entity_id": str(copy_view.id),
            "copy_assigned_seq": copy_seq,
            "server_row": _serialize_merged_view_row(existing),
        }

    # op == "upsert"
    if existing is not None and existing.owner_id != ctx.owner_id:
        raise _RejectMutation("OWNER_MISMATCH", "实体标识不可用")

    effective_ts = _effective_client_ts(
        server_now=server_now,
        client_sent_at=client_sent_at,
        client_updated_at=client_updated_at,
    )

    if existing is None:
        validated = _validate_merged_view_patch(patch, is_create=True)
        # Lock the patient row (even soft-deleted) to serialise against
        # concurrent merged-view writes and patient cascade deletes.
        patient = await db.scalar(
            select(Patient)
            .where(Patient.id == validated["patient_id"])
            .with_for_update()
        )
        if patient is None or patient.owner_id != ctx.owner_id:
            raise _RejectMutation("PARENT_PATIENT_MISSING", "关联患者不存在或已删除")
        state: dict[str, Any] = {
            "patient_id": patient.id,
            "source_ids": validated["source_ids"],
            "display_date": validated.get("display_date"),
            "strategy": validated.get("strategy", "worst"),
            "resolutions": {
                k: v
                for k, v in validated.get("resolutions", {}).items()
                if v in set(validated["source_ids"])
            },
        }
        if state["display_date"] is None:
            # Default to the earliest live source date; when sources are
            # already gone the copy still needs a date, so fall back to
            # the server date.
            try:
                charts = await check_source_charts(
                    db, ctx.owner_id, patient.id, list(state["source_ids"])
                )
                state["display_date"] = min(c.chart_date for c in charts)
            except MergedViewError:
                state["display_date"] = server_now.date()
        problem, conflicts = await _merged_domain_problem(
            db, ctx=ctx, patient=patient, state=state, exclude_id=None
        )
        if problem == "source":
            # Source deleted / patient deleted while offline: source
            # deletion wins, the proposal is kept as an inactive copy.
            copy_view, copy_seq = await _save_merged_view_conflict_copy(
                db, ctx=ctx, state=state, conflict_of_id=entity_id,
                mutation_id=mutation_id, server_now=server_now,
                client_updated_at=client_updated_at, winner="delete",
                resolution="copy_saved", request=request, copy_id=entity_id,
            )
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "merged_view",
                "entity_id": str(entity_id),
                "winner": "delete",
                "resolution": "copy_saved",
                "new_version": int(copy_view.version or 1),
                "assigned_seq": copy_seq,
                "copy_entity_id": str(copy_view.id),
                "copy_assigned_seq": copy_seq,
                "is_conflict_copy": True,
                "server_row": _serialize_merged_view_row(copy_view),
            }
        demoted_ids: list[str] = []
        if problem == "collision":
            if not _incoming_wins_over(
                effective_ts=effective_ts, entity_id=entity_id, conflicts=conflicts
            ):
                winner_view = max(
                    conflicts, key=lambda v: (_as_utc(v.updated_at), str(v.id))
                )
                copy_view, copy_seq = await _save_merged_view_conflict_copy(
                    db, ctx=ctx, state=state, conflict_of_id=winner_view.id,
                    mutation_id=mutation_id, server_now=server_now,
                    client_updated_at=client_updated_at, winner="server",
                    resolution="copy_saved", request=request, copy_id=entity_id,
                )
                return {
                    "mutation_id": mutation_id,
                    "status": "conflict_resolved",
                    "entity_type": "merged_view",
                    "entity_id": str(entity_id),
                    "winner": "server",
                    "resolution": "copy_saved",
                    "new_version": int(copy_view.version or 1),
                    "assigned_seq": copy_seq,
                    "copy_entity_id": str(copy_view.id),
                    "copy_assigned_seq": copy_seq,
                    "is_conflict_copy": True,
                    "winner_entity_id": str(winner_view.id),
                    "winner_version": int(winner_view.version or 1),
                    "winner_assigned_seq": int(winner_view.server_seq or 0),
                    "server_row": _serialize_merged_view_row(winner_view),
                }
            for loser in conflicts:
                await _demote_merged_view(
                    db, ctx=ctx, view=loser, conflict_of_id=entity_id,
                    mutation_id=mutation_id, server_now=server_now,
                    client_updated_at=client_updated_at, winner="client",
                    resolution="copy_saved", request=request,
                )
                demoted_ids.append(str(loser.id))
        view = MergedView(
            id=entity_id,
            owner_id=ctx.owner_id,
            patient_id=patient.id,
            source_ids=list(state["source_ids"]),
            display_date=state["display_date"],
            strategy=state["strategy"],
            resolutions=copy.deepcopy(state["resolutions"]),
            conflict_of_id=None,
            version=1,
            server_seq=0,
            created_at=server_now,
            updated_at=server_now,
            deleted_at=None,
        )
        db.add(view)
        await db.flush()
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="merged_view",
            entity_id=view.id,
            op="upsert",
            entity_version=1,
            changed_fields=merged_view_fields(view, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        view.server_seq = seq
        patient.updated_at = server_now
        await db.flush()
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=ctx.owner_id,
                user=ctx.user,
                entity_type="merged_view",
                entity_id=view.id,
                action="merged_view.create",
                patient_id=patient.id,
                summary=summarize(
                    "merged_view.create", [], patient.record_no
                ),
                metadata=_audit_metadata(
                    ctx=ctx,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    conflict=(
                        {
                            "winner": "client",
                            "resolution": "copy_saved",
                            "copy_entity_ids": demoted_ids,
                        }
                        if demoted_ids
                        else None
                    ),
                ),
                new_version=1,
                request=request,
            )
        if demoted_ids:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "merged_view",
                "entity_id": str(view.id),
                "winner": "client",
                "resolution": "copy_saved",
                "new_version": 1,
                "assigned_seq": seq,
                "copy_entity_id": demoted_ids[0],
                "copy_entity_ids": demoted_ids,
                "server_row": _serialize_merged_view_row(view),
            }
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "merged_view",
            "entity_id": str(view.id),
            "new_version": 1,
            "assigned_seq": seq,
        }

    # Existing view owned by ctx.owner_id.
    if base_version is not None and base_version > int(existing.version or 1):
        raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")
    validated = _validate_merged_view_patch(patch, is_create=False)
    if "patient_id" in validated:
        if validated["patient_id"] != existing.patient_id:
            raise _RejectMutation("IMMUTABLE_FIELD", "不允许修改合并视图所属 patient_id")
        validated.pop("patient_id")
    patient = await db.scalar(
        select(Patient).where(Patient.id == existing.patient_id).with_for_update()
    )
    if patient is None:
        raise _RejectMutation("PARENT_PATIENT_MISSING", "关联患者不存在或已删除")

    state = _merged_view_state_of(existing)
    for key in ("source_ids", "display_date", "strategy", "resolutions"):
        if key in validated:
            state[key] = copy.deepcopy(validated[key])
    # Prune resolutions pointing outside the (possibly new) sources
    # instead of rejecting: they fall back to the strategy.
    state["resolutions"] = {
        k: v
        for k, v in state["resolutions"].items()
        if v in set(state["source_ids"])
    }

    if existing.deleted_at is None and _merged_patch_matches_row(existing, state):
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "merged_view",
            "entity_id": str(existing.id),
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
        }

    # Inactive conflict copies stay inactive; edits only update the
    # backup itself (manual restore creates a fresh active view).
    if existing.conflict_of_id is not None:
        if base_version is not None and base_version == int(existing.version or 1) \
                and existing.deleted_at is None:
            seq = await _apply_merged_state(
                db, ctx=ctx, view=existing, state=state,
                mutation_id=mutation_id, server_now=server_now,
                client_updated_at=client_updated_at, conflict=None,
                request=request,
            )
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": seq,
            }
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "winner": "delete" if existing.deleted_at is not None else "server",
                "resolution": (
                    "kept_delete" if existing.deleted_at is not None else "kept_server"
                ),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_merged_view_row(existing),
            }
        was_deleted = existing.deleted_at is not None
        seq = await _apply_merged_state(
            db, ctx=ctx, view=existing, state=state,
            mutation_id=mutation_id, server_now=server_now,
            client_updated_at=client_updated_at,
            conflict={
                "winner": "edit" if was_deleted else "client",
                "resolution": "restored_from_delete" if was_deleted else "lww_overwrite",
            },
            request=request,
            full_fields=was_deleted,
        )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "merged_view",
            "entity_id": str(existing.id),
            "winner": "edit" if was_deleted else "client",
            "resolution": "restored_from_delete" if was_deleted else "lww_overwrite",
            "new_version": int(existing.version or 1),
            "assigned_seq": seq,
            "server_row": _serialize_merged_view_row(existing),
        }

    problem, conflicts = await _merged_domain_problem(
        db, ctx=ctx, patient=patient, state=state, exclude_id=existing.id
    )

    async def _proposal_copy(winner: str) -> dict[str, Any]:
        copy_view, copy_seq = await _save_merged_view_conflict_copy(
            db, ctx=ctx, state=state, conflict_of_id=existing.id,
            mutation_id=mutation_id, server_now=server_now,
            client_updated_at=client_updated_at, winner=winner,
            resolution="copy_saved", request=request,
        )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "merged_view",
            "entity_id": str(existing.id),
            "winner": winner,
            "resolution": "copy_saved",
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
            "copy_entity_id": str(copy_view.id),
            "copy_assigned_seq": copy_seq,
            "server_row": _serialize_merged_view_row(existing),
        }

    # Edit vs delete (server view soft-deleted).
    if existing.deleted_at is not None:
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins or problem is not None:
            return await _proposal_copy("delete")
        seq = await _apply_merged_state(
            db, ctx=ctx, view=existing, state=state,
            mutation_id=mutation_id, server_now=server_now,
            client_updated_at=client_updated_at,
            conflict={"winner": "edit", "resolution": "restored_from_delete"},
            request=request, full_fields=True,
        )
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "merged_view",
            "entity_id": str(existing.id),
            "winner": "edit",
            "resolution": "restored_from_delete",
            "new_version": int(existing.version or 1),
            "assigned_seq": seq,
            "server_row": _serialize_merged_view_row(existing),
        }

    # Normal update.
    if base_version is not None and base_version == int(existing.version or 1):
        if problem is None:
            seq = await _apply_merged_state(
                db, ctx=ctx, view=existing, state=state,
                mutation_id=mutation_id, server_now=server_now,
                client_updated_at=client_updated_at, conflict=None,
                request=request,
            )
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": seq,
            }
        if problem == "collision" and _incoming_wins_over(
            effective_ts=effective_ts, entity_id=entity_id, conflicts=conflicts
        ):
            demoted_ids = []
            for loser in conflicts:
                await _demote_merged_view(
                    db, ctx=ctx, view=loser, conflict_of_id=existing.id,
                    mutation_id=mutation_id, server_now=server_now,
                    client_updated_at=client_updated_at, winner="client",
                    resolution="copy_saved", request=request,
                )
                demoted_ids.append(str(loser.id))
            seq = await _apply_merged_state(
                db, ctx=ctx, view=existing, state=state,
                mutation_id=mutation_id, server_now=server_now,
                client_updated_at=client_updated_at,
                conflict={
                    "winner": "client",
                    "resolution": "copy_saved",
                    "copy_entity_ids": demoted_ids,
                },
                request=request,
            )
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "merged_view",
                "entity_id": str(existing.id),
                "winner": "client",
                "resolution": "copy_saved",
                "new_version": int(existing.version or 1),
                "assigned_seq": seq,
                "copy_entity_id": demoted_ids[0],
                "copy_entity_ids": demoted_ids,
                "server_row": _serialize_merged_view_row(existing),
            }
        return await _proposal_copy("delete" if problem == "source" else "server")

    # Update vs update conflict.
    client_wins = _compute_client_wins(
        server_now=server_now,
        client_sent_at=client_sent_at,
        client_updated_at=client_updated_at,
        server_updated_at=existing.updated_at,
    )
    if not client_wins:
        return await _proposal_copy("server")
    if problem is not None:
        return await _proposal_copy("delete" if problem == "source" else "server")
    copy_view, copy_seq = await _save_merged_view_conflict_copy(
        db, ctx=ctx, state=_merged_view_state_of(existing),
        conflict_of_id=existing.id, mutation_id=mutation_id,
        server_now=server_now, client_updated_at=client_updated_at,
        winner="client", resolution="copy_saved", request=request,
    )
    seq = await _apply_merged_state(
        db, ctx=ctx, view=existing, state=state,
        mutation_id=mutation_id, server_now=server_now,
        client_updated_at=client_updated_at,
        conflict={
            "winner": "client",
            "resolution": "copy_saved",
            "copy_entity_id": str(copy_view.id),
        },
        request=request,
    )
    return {
        "mutation_id": mutation_id,
        "status": "conflict_resolved",
        "entity_type": "merged_view",
        "entity_id": str(existing.id),
        "winner": "client",
        "resolution": "copy_saved",
        "new_version": int(existing.version or 1),
        "assigned_seq": seq,
        "copy_entity_id": str(copy_view.id),
        "copy_assigned_seq": copy_seq,
        "server_row": _serialize_merged_view_row(existing),
    }


async def _apply_setting_mutation(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    entity_id: uuid.UUID,
    op: str,
    base_version: Optional[int],
    patch: dict[str, Any],
    mutation_id: str,
    client_updated_at: datetime,
    client_sent_at: datetime,
    server_now: datetime,
) -> dict[str, Any]:
    existing = await db.scalar(
        select(UserSetting).where(UserSetting.id == entity_id).with_for_update()
    )

    if op == "delete":
        if existing is None or existing.owner_id != ctx.owner_id:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "app_setting",
                "entity_id": str(entity_id),
                "new_version": None,
                "assigned_seq": None,
            }
        expected_id = user_setting_entity_id(ctx.owner_id, existing.key)
        if entity_id != expected_id:
            raise _RejectMutation("VALIDATION_ERROR", "entity_id 与 setting key 派生值不符")
        if base_version is not None and base_version > int(existing.version or 1):
            raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")
        if existing.deleted_at is not None:
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "app_setting",
                "entity_id": str(existing.id),
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
            }
        if base_version is not None and base_version == int(existing.version or 1):
            existing.deleted_at = server_now
            existing.version = int(existing.version or 1) + 1
            existing.updated_at = server_now
            seq = await append_changelog(
                db,
                owner_id=ctx.owner_id,
                entity_type="app_setting",
                entity_id=existing.id,
                op="delete",
                entity_version=existing.version,
                changed_fields=None,
                actor_user_id=ctx.user.id,
                source_device_id=ctx.device_id,
                client_mutation_id=mutation_id,
            )
            existing.server_seq = seq
            await db.flush()
            return {
                "mutation_id": mutation_id,
                "status": "applied",
                "entity_type": "app_setting",
                "entity_id": str(existing.id),
                "new_version": existing.version,
                "assigned_seq": seq,
            }
        client_wins = _compute_client_wins(
            server_now=server_now,
            client_sent_at=client_sent_at,
            client_updated_at=client_updated_at,
            server_updated_at=existing.updated_at,
        )
        if not client_wins:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "app_setting",
                "entity_id": str(existing.id),
                "winner": "edit",
                "resolution": "kept_edit",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_setting_row(existing),
            }
        existing.deleted_at = server_now
        existing.version = int(existing.version or 1) + 1
        existing.updated_at = server_now
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="app_setting",
            entity_id=existing.id,
            op="delete",
            entity_version=existing.version,
            changed_fields=None,
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "app_setting",
            "entity_id": str(existing.id),
            "winner": "delete",
            "resolution": "deleted",
            "new_version": existing.version,
            "assigned_seq": seq,
            "server_row": _serialize_setting_row(existing),
        }

    # op == "upsert"
    if existing is not None and existing.owner_id != ctx.owner_id:
        raise _RejectMutation("OWNER_MISMATCH", "实体标识不可用")

    if existing is None:
        validated = _validate_setting_patch(patch, is_create=True)
        expected_id = user_setting_entity_id(ctx.owner_id, validated["key"])
        if entity_id != expected_id:
            raise _RejectMutation("VALIDATION_ERROR", "entity_id 必须等于 UUIDv5(USER_SETTING_NS, owner_id:key)")
        setting = UserSetting(
            id=entity_id,
            owner_id=ctx.owner_id,
            key=validated["key"],
            value=copy.deepcopy(validated["value"]),
            version=1,
            server_seq=0,
            created_at=server_now,
            updated_at=server_now,
            deleted_at=None,
        )
        db.add(setting)
        try:
            await db.flush()
        except IntegrityError:
            raise _RejectMutation("VALIDATION_ERROR", "设置键冲突")
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="app_setting",
            entity_id=setting.id,
            op="upsert",
            entity_version=1,
            changed_fields=_setting_fields(setting, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        setting.server_seq = seq
        await db.flush()
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "app_setting",
            "entity_id": str(setting.id),
            "new_version": 1,
            "assigned_seq": seq,
        }

    # Existing setting owned by ctx.owner_id
    if base_version is not None and base_version > int(existing.version or 1):
        raise _RejectMutation("VALIDATION_ERROR", "base_version 不能大于服务端当前版本")

    validated = _validate_setting_patch(patch, is_create=False)
    if "key" in validated:
        if validated["key"] != existing.key:
            raise _RejectMutation("IMMUTABLE_FIELD", "不允许修改设置 key")
    expected_id = user_setting_entity_id(ctx.owner_id, existing.key)
    if entity_id != expected_id:
        raise _RejectMutation("VALIDATION_ERROR", "entity_id 必须等于 UUIDv5(USER_SETTING_NS, owner_id:key)")
    if "value" not in validated:
        raise _RejectMutation("VALIDATION_ERROR", "更新设置缺少必填字段: value")

    new_val = validated["value"]
    if existing.deleted_at is None and existing.value == new_val:
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "app_setting",
            "entity_id": str(existing.id),
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
        }

    if base_version is not None and base_version == int(existing.version or 1) and existing.deleted_at is None:
        existing.value = copy.deepcopy(new_val)
        existing.version = int(existing.version or 1) + 1
        existing.updated_at = server_now
        await db.flush()
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="app_setting",
            entity_id=existing.id,
            op="upsert",
            entity_version=existing.version,
            changed_fields=_setting_fields(existing, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        return {
            "mutation_id": mutation_id,
            "status": "applied",
            "entity_type": "app_setting",
            "entity_id": str(existing.id),
            "new_version": existing.version,
            "assigned_seq": seq,
        }

    # LWW conflict (or edit vs delete)
    client_wins = _compute_client_wins(
        server_now=server_now,
        client_sent_at=client_sent_at,
        client_updated_at=client_updated_at,
        server_updated_at=existing.updated_at,
    )
    if existing.deleted_at is not None:
        if not client_wins:
            return {
                "mutation_id": mutation_id,
                "status": "conflict_resolved",
                "entity_type": "app_setting",
                "entity_id": str(existing.id),
                "winner": "delete",
                "resolution": "kept_delete",
                "new_version": int(existing.version or 1),
                "assigned_seq": int(existing.server_seq or 0),
                "server_row": _serialize_setting_row(existing),
            }
        existing.deleted_at = None
        existing.value = copy.deepcopy(new_val)
        existing.version = int(existing.version or 1) + 1
        existing.updated_at = server_now
        await db.flush()
        seq = await append_changelog(
            db,
            owner_id=ctx.owner_id,
            entity_type="app_setting",
            entity_id=existing.id,
            op="upsert",
            entity_version=existing.version,
            changed_fields=_setting_fields(existing, include_updated_at=True),
            actor_user_id=ctx.user.id,
            source_device_id=ctx.device_id,
            client_mutation_id=mutation_id,
        )
        existing.server_seq = seq
        await db.flush()
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "app_setting",
            "entity_id": str(existing.id),
            "winner": "edit",
            "resolution": "restored_from_delete",
            "new_version": existing.version,
            "assigned_seq": seq,
            "server_row": _serialize_setting_row(existing),
        }

    if not client_wins:
        return {
            "mutation_id": mutation_id,
            "status": "conflict_resolved",
            "entity_type": "app_setting",
            "entity_id": str(existing.id),
            "winner": "server",
            "resolution": "kept_server",
            "new_version": int(existing.version or 1),
            "assigned_seq": int(existing.server_seq or 0),
            "server_row": _serialize_setting_row(existing),
        }

    existing.value = copy.deepcopy(new_val)
    existing.version = int(existing.version or 1) + 1
    existing.updated_at = server_now
    await db.flush()
    seq = await append_changelog(
        db,
        owner_id=ctx.owner_id,
        entity_type="app_setting",
        entity_id=existing.id,
        op="upsert",
        entity_version=existing.version,
        changed_fields=_setting_fields(existing, include_updated_at=True),
        actor_user_id=ctx.user.id,
        source_device_id=ctx.device_id,
        client_mutation_id=mutation_id,
    )
    existing.server_seq = seq
    await db.flush()
    return {
        "mutation_id": mutation_id,
        "status": "conflict_resolved",
        "entity_type": "app_setting",
        "entity_id": str(existing.id),
        "winner": "client",
        "resolution": "lww_overwrite",
        "new_version": existing.version,
        "assigned_seq": seq,
        "server_row": _serialize_setting_row(existing),
    }


async def _record_idempotency(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    mutation_id: str,
    result: dict[str, Any],
    server_now: datetime,
) -> None:
    retention_days = int(settings.SYNC_IDEMPOTENCY_RETENTION_DAYS)
    db.add(
        SyncIdempotencyKey(
            owner_id=ctx.owner_id,
            device_id=ctx.device_id,
            mutation_id=mutation_id,
            result_json=result,
            created_at=server_now,
            expires_at=server_now + timedelta(days=retention_days),
        )
    )
    await db.flush()


async def _process_one_mutation(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    raw: Any,
    client_sent_at: datetime,
    server_now: datetime,
    request: Optional[Request],
) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {
            "mutation_id": None,
            "status": "rejected",
            "error_code": "VALIDATION_ERROR",
            "message": "mutation 必须为对象",
        }

    mutation_id = raw.get("mutation_id")
    if not isinstance(mutation_id, str) or not mutation_id.strip() or len(mutation_id.strip()) > 64:
        return {
            "mutation_id": mutation_id if isinstance(mutation_id, str) else None,
            "status": "rejected",
            "error_code": "VALIDATION_ERROR",
            "message": "mutation_id 必须为 1-64 字符的非空字符串",
        }
    mutation_id = mutation_id.strip()

    # Check idempotency before running mutation logic.
    existing_idem = await db.get(
        SyncIdempotencyKey, (ctx.owner_id, ctx.device_id, mutation_id)
    )
    if existing_idem is not None:
        orig = existing_idem.result_json or {}
        return {
            "mutation_id": mutation_id,
            "status": "duplicate",
            "entity_type": orig.get("entity_type") or raw.get("entity_type"),
            "entity_id": orig.get("entity_id") or raw.get("entity_id"),
            "original_result": orig,
        }

    def _reject(code: str, message: str, etype: Any = None, eid: Any = None) -> dict[str, Any]:
        res: dict[str, Any] = {
            "mutation_id": mutation_id,
            "status": "rejected",
            "error_code": code,
            "message": message,
        }
        if isinstance(etype, str):
            res["entity_type"] = etype
        if isinstance(eid, str):
            res["entity_id"] = eid
        return res

    entity_type = raw.get("entity_type")
    if entity_type not in ENTITY_ORDER:
        result = _reject("VALIDATION_ERROR", "entity_type 非法", entity_type, raw.get("entity_id"))
        async with db.begin_nested():
            await _record_idempotency(
                db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
            )
        await db.commit()
        return result

    try:
        entity_id = _parse_uuid(raw.get("entity_id"))
    except Exception:
        result = _reject("VALIDATION_ERROR", "entity_id 必须为有效 UUID", entity_type, raw.get("entity_id"))
        async with db.begin_nested():
            await _record_idempotency(
                db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
            )
        await db.commit()
        return result

    op = raw.get("op")
    if op not in ("upsert", "delete"):
        result = _reject("VALIDATION_ERROR", "op 必须为 upsert 或 delete", entity_type, str(entity_id))
        async with db.begin_nested():
            await _record_idempotency(
                db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
            )
        await db.commit()
        return result

    base_version = raw.get("base_version")
    if base_version is not None:
        if isinstance(base_version, bool) or not isinstance(base_version, int) or base_version < 1:
            result = _reject(
                "VALIDATION_ERROR", "base_version 必须为正整数或 null", entity_type, str(entity_id)
            )
            async with db.begin_nested():
                await _record_idempotency(
                    db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
                )
            await db.commit()
            return result

    try:
        client_updated_at = _parse_iso_datetime(
            raw.get("client_updated_at"), field_name="client_updated_at"
        )
    except Exception:
        result = _reject(
            "VALIDATION_ERROR", "client_updated_at 必须为有效 ISO 时间", entity_type, str(entity_id)
        )
        async with db.begin_nested():
            await _record_idempotency(
                db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
            )
        await db.commit()
        return result

    patch = raw.get("patch")
    if op == "upsert":
        if not isinstance(patch, dict):
            result = _reject("VALIDATION_ERROR", "upsert 的 patch 必须为对象", entity_type, str(entity_id))
            async with db.begin_nested():
                await _record_idempotency(
                    db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
                )
            await db.commit()
            return result
    else:
        if patch is None:
            patch = {}
        elif not isinstance(patch, dict):
            result = _reject("VALIDATION_ERROR", "delete 的 patch 必须为对象或 null", entity_type, str(entity_id))
            async with db.begin_nested():
                await _record_idempotency(
                    db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
                )
            await db.commit()
            return result

    try:
        async with db.begin_nested():
            if entity_type == "patient":
                result = await _apply_patient_mutation(
                    db,
                    ctx=ctx,
                    entity_id=entity_id,
                    op=op,
                    base_version=base_version,
                    patch=patch,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    client_sent_at=client_sent_at,
                    server_now=server_now,
                    request=request,
                )
            elif entity_type == "chart":
                result = await _apply_chart_mutation(
                    db,
                    ctx=ctx,
                    entity_id=entity_id,
                    op=op,
                    base_version=base_version,
                    patch=patch,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    client_sent_at=client_sent_at,
                    server_now=server_now,
                    request=request,
                )
            elif entity_type == "merged_view":
                result = await _apply_merged_view_mutation(
                    db,
                    ctx=ctx,
                    entity_id=entity_id,
                    op=op,
                    base_version=base_version,
                    patch=patch,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    client_sent_at=client_sent_at,
                    server_now=server_now,
                    request=request,
                )
            else:
                result = await _apply_setting_mutation(
                    db,
                    ctx=ctx,
                    entity_id=entity_id,
                    op=op,
                    base_version=base_version,
                    patch=patch,
                    mutation_id=mutation_id,
                    client_updated_at=client_updated_at,
                    client_sent_at=client_sent_at,
                    server_now=server_now,
                )
            await _record_idempotency(
                db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
            )
        await db.commit()
        return result
    except _RejectMutation as rej:
        # Savepoint rolled back cleanly; persist deterministic rejection in idempotency table.
        result = _reject(rej.code, rej.message, entity_type, str(entity_id))
        async with db.begin_nested():
            await _record_idempotency(
                db, ctx=ctx, mutation_id=mutation_id, result=result, server_now=server_now
            )
        await db.commit()
        return result
    except Exception as exc:
        await db.rollback()
        # Full rollback expires ORM instances (incl. ctx.user); reload it so
        # the next mutation in this batch does not lazy-load outside the
        # async greenlet (MissingGreenlet) and fail spuriously.
        try:
            await db.refresh(ctx.user)
        except Exception:
            logger.exception("sync push: failed to reload ctx.user after rollback")
        if _is_retryable_db_error(exc):
            return {
                "mutation_id": mutation_id,
                "status": "retryable_error",
                "error_code": "LOCK_TIMEOUT",
                "message": "服务端繁忙，请稍后重试",
            }
        # Isolate unexpected per-mutation failures: one poison mutation must
        # not 500 the whole batch (blocking its batch-mates on every retry).
        # Not recorded in idempotency, so a later retry can still succeed
        # once the cause is fixed; the client backs this row off alone.
        logger.exception(
            "sync push mutation failed entity_type=%s entity_id=%s",
            entity_type,
            entity_id,
        )
        return {
            "mutation_id": mutation_id,
            "status": "retryable_error",
            "error_code": "INTERNAL_ERROR",
            "message": "服务端处理该变更时出错，将自动重试",
        }


async def push_mutations(
    db: AsyncSession,
    *,
    ctx: SyncContext,
    payload: dict[str, Any],
    request: Optional[Request] = None,
) -> dict[str, Any]:
    server_now = _now()
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=422,
            detail={"code": "VALIDATION_ERROR", "message": "请求体必须为 JSON 对象"},
        )
    try:
        client_sent_at = _parse_iso_datetime(
            payload.get("client_sent_at"), field_name="client_sent_at"
        )
    except Exception as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "VALIDATION_ERROR", "message": str(exc)},
        )

    mutations = payload.get("mutations")
    if not isinstance(mutations, list):
        raise HTTPException(
            status_code=422,
            detail={"code": "VALIDATION_ERROR", "message": "mutations 必须为数组"},
        )
    max_mutations = int(settings.SYNC_PUSH_MAX_MUTATIONS)
    if len(mutations) > max_mutations:
        raise HTTPException(
            status_code=413,
            detail={
                "code": "BATCH_TOO_LARGE",
                "message": f"单批 mutations 数量不能超过 {max_mutations}",
            },
        )

    # Single-batch apply order (only when merged views are involved, so
    # existing batches keep their exact order): patient upsert -> chart
    # upsert -> merged_view delete -> merged_view upsert -> chart
    # delete -> patient delete -> app_setting. This lets one offline
    # batch create sources + view, or release a view + delete its
    # sources, without spurious collisions. Stable within each class;
    # results are matched by mutation_id on the client.
    if any(
        isinstance(m, dict) and m.get("entity_type") == "merged_view"
        for m in mutations
    ):
        def _apply_priority(raw: Any) -> int:
            if not isinstance(raw, dict):
                return 99
            etype, op = raw.get("entity_type"), raw.get("op")
            if etype == "patient" and op == "upsert":
                return 0
            if etype == "chart" and op == "upsert":
                return 1
            if etype == "merged_view" and op == "delete":
                return 2
            if etype == "merged_view" and op == "upsert":
                return 3
            if etype == "chart" and op == "delete":
                return 4
            if etype == "patient" and op == "delete":
                return 5
            if etype == "app_setting":
                return 6
            return 99

        mutations = sorted(mutations, key=_apply_priority)

    results: list[dict[str, Any]] = []
    for raw in mutations:
        res = await _process_one_mutation(
            db,
            ctx=ctx,
            raw=raw,
            client_sent_at=client_sent_at,
            server_now=server_now,
            request=request,
        )
        results.append(res)

    return {
        "server_now": server_now.isoformat(),
        "results": results,
    }
