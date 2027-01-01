"""Business audit log (patients / charts), separate from account-kit's
account-security audit. Append-only events + key-node chart snapshots +
an edit-session buffer that coalesces autosave writes into one net-diff
event per editing session.

Failure policy: audit writes run inside a SAVEPOINT. If an audit write
fails, it is rolled back to the savepoint and logged, and the business
write still commits -- auditing must never break saving clinical data.
"""

from __future__ import annotations

import copy
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit_dsl_patch import build_chart_dsl_patch
from app.models import AuditEvent, Chart, ChartSnapshot, EditAuditBuffer, Patient

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1
MAX_CHANGES = 200
# A buffered edit session is flushed when idle this long (lazy flush on
# timeline reads) or when the session runs this long in total.
BUFFER_IDLE = timedelta(minutes=5)
BUFFER_MAX_AGE = timedelta(minutes=30)

SITE_LABELS = ["近中", "中央", "远中"]
PLAQUE_LABELS = ["近中", "颊侧", "远中", "舌侧"]
TOOTH_TYPE_LABELS = {
    "natural": "天然牙",
    "implant": "种植体",
    "crown": "冠修复",
    "bridge": "桥体",
    "removable": "活动义齿",
    "missing": "缺失",
}
SMOKING_LABELS = {"": "未记录", "none": "不吸烟", "light": "吸烟<20支/天", "heavy": "吸烟≥20支/天"}
SYSTEMIC_LABELS = {"": "未记录", "none": "无", "present": "有"}
PATIENT_FIELD_LABELS = {
    "name": "姓名",
    "record_no": "病历号",
    "gender": "性别",
    "birth_date": "出生日期",
    "phone": "联系电话",
    "id_card": "身份证号",
}
GENDER_LABELS = {"male": "男", "female": "女", "": "未填写"}


def _fmt(value: Any) -> Any:
    return value


def _as_list(value: Any, default: list) -> list:
    return value if isinstance(value, list) else default


def _site_changes(changes: list, fdi: str, side_label: str, metric: str, field: str, a: dict, b: dict):
    av = _as_list(a.get(field), [None, None, None])
    bv = _as_list(b.get(field), [None, None, None])
    for i in range(3):
        old = av[i] if i < len(av) else None
        new = bv[i] if i < len(bv) else None
        if old != new:
            changes.append(
                {
                    "path": f"teeth.{fdi}.{field}.{i}",
                    "label": f"{fdi}牙 {side_label} {SITE_LABELS[i]}{metric}",
                    "old": old,
                    "new": new,
                }
            )


def _tri_bool_changes(changes: list, fdi: str, side_label: str, metric: str, field: str, a: dict, b: dict):
    a_has = isinstance(a.get(field), list)
    b_has = isinstance(b.get(field), list)
    if not a_has and not b_has:
        return
    av = a.get(field) if a_has else []
    bv = b.get(field) if b_has else []
    for i in range(3):
        old = ("有" if (i < len(av) and av[i]) else "无") if a_has else "未查"
        new = ("有" if (i < len(bv) and bv[i]) else "无") if b_has else "未查"
        if old != new:
            changes.append(
                {
                    "path": f"teeth.{fdi}.{field}.{i}",
                    "label": f"{fdi}牙 {side_label} {SITE_LABELS[i]}{metric}",
                    "old": old,
                    "new": new,
                }
            )


def _plaque_site_label(value: Any) -> str:
    if value is None:
        return "未查"
    return "有" if bool(value) else "无"


def chart_state(chart: Chart) -> dict:
    return {
        "chart_date": chart.chart_date.isoformat() if chart.chart_date else None,
        "data": copy.deepcopy(chart.data or {}),
        "bone_loss_percent": chart.bone_loss_percent,
        "smoking": chart.smoking or "",
        "smoking_cigs_per_day": chart.smoking_cigs_per_day,
        "systemic": chart.systemic or "",
        "hba1c": chart.hba1c,
        "visible_items": copy.deepcopy(chart.visible_items),
    }


def diff_chart_states(before: dict, after: dict) -> list[dict]:
    """Field-level diff between two chart states, clinician-readable."""
    changes: list[dict] = []
    if before.get("chart_date") != after.get("chart_date"):
        changes.append(
            {
                "path": "chart_date",
                "label": "检查日期",
                "old": before.get("chart_date"),
                "new": after.get("chart_date"),
            }
        )
    if before.get("bone_loss_percent") != after.get("bone_loss_percent"):
        changes.append(
            {
                "path": "bone_loss_percent",
                "label": "最大骨吸收%",
                "old": before.get("bone_loss_percent"),
                "new": after.get("bone_loss_percent"),
            }
        )
    if (before.get("smoking") or "") != (after.get("smoking") or ""):
        changes.append(
            {
                "path": "smoking",
                "label": "吸烟",
                "old": SMOKING_LABELS.get(before.get("smoking") or "", before.get("smoking")),
                "new": SMOKING_LABELS.get(after.get("smoking") or "", after.get("smoking")),
            }
        )
    if before.get("smoking_cigs_per_day") != after.get("smoking_cigs_per_day"):
        changes.append(
            {
                "path": "smoking_cigs_per_day",
                "label": "日吸烟支数",
                "old": before.get("smoking_cigs_per_day"),
                "new": after.get("smoking_cigs_per_day"),
            }
        )
    if (before.get("systemic") or "") != (after.get("systemic") or ""):
        changes.append(
            {
                "path": "systemic",
                "label": "全身因素",
                "old": SYSTEMIC_LABELS.get(before.get("systemic") or "", before.get("systemic")),
                "new": SYSTEMIC_LABELS.get(after.get("systemic") or "", after.get("systemic")),
            }
        )
    if before.get("hba1c") != after.get("hba1c"):
        changes.append(
            {
                "path": "hba1c",
                "label": "HbA1c(%)",
                "old": before.get("hba1c"),
                "new": after.get("hba1c"),
            }
        )
    if (before.get("visible_items") or None) != (after.get("visible_items") or None):
        fmt = lambda v: "全部" if not v else "/".join(str(x).upper() for x in v)
        changes.append(
            {
                "path": "visible_items",
                "label": "录入项目",
                "old": fmt(before.get("visible_items")),
                "new": fmt(after.get("visible_items")),
            }
        )
    # Tolerate legacy/imported chart payloads whose shape predates the
    # current FDI-keyed dict (e.g. scalar values under non-FDI keys):
    # audit diffing must never crash the business write it describes.
    a_data = before.get("data") if isinstance(before.get("data"), dict) else {}
    b_data = after.get("data") if isinstance(after.get("data"), dict) else {}
    for fdi in sorted(set(a_data) | set(b_data), key=lambda x: int(x) if str(x).isdigit() else 999):
        a = a_data.get(fdi) if isinstance(a_data.get(fdi), dict) else {}
        b = b_data.get(fdi) if isinstance(b_data.get(fdi), dict) else {}
        if a == b:
            continue
        if a.get("tooth_type", "natural") != b.get("tooth_type", "natural"):
            changes.append(
                {
                    "path": f"teeth.{fdi}.tooth_type",
                    "label": f"{fdi}牙 牙位类型",
                    "old": TOOTH_TYPE_LABELS.get(a.get("tooth_type", "natural"), a.get("tooth_type")),
                    "new": TOOTH_TYPE_LABELS.get(b.get("tooth_type", "natural"), b.get("tooth_type")),
                }
            )
        if a.get("mobility") != b.get("mobility"):
            changes.append(
                {
                    "path": f"teeth.{fdi}.mobility",
                    "label": f"{fdi}牙 MOB",
                    "old": a.get("mobility"),
                    "new": b.get("mobility"),
                }
            )
        if a.get("keratinized_tissue_width") != b.get("keratinized_tissue_width"):
            changes.append(
                {
                    "path": f"teeth.{fdi}.keratinized_tissue_width",
                    "label": f"{fdi}牙 KTW",
                    "old": a.get("keratinized_tissue_width"),
                    "new": b.get("keratinized_tissue_width"),
                }
            )
        for side, side_label in (("buccal", "颊侧"), ("lingual", "舌侧")):
            _site_changes(changes, fdi, side_label, "PD", f"probing_depth_{side}", a, b)
            _site_changes(changes, fdi, side_label, "GM", f"recession_{side}", a, b)
            _tri_bool_changes(changes, fdi, side_label, "BOP", f"bleeding_{side}", a, b)
            _tri_bool_changes(changes, fdi, side_label, "SUP", f"suppuration_{side}", a, b)
            av = _as_list(a.get(f"furcation_{side}"), [])
            bv = _as_list(b.get(f"furcation_{side}"), [])
            for i in range(max(len(av), len(bv))):
                old = av[i] if i < len(av) else None
                new = bv[i] if i < len(bv) else None
                if old != new:
                    changes.append(
                        {
                            "path": f"teeth.{fdi}.furcation_{side}.{i}",
                            "label": f"{fdi}牙 {side_label} FURC",
                            "old": old,
                            "new": new,
                        }
                    )
        av = _as_list(a.get("plaque"), [None, None, None, None])
        bv = _as_list(b.get("plaque"), [None, None, None, None])
        for i in range(4):
            old = _plaque_site_label(av[i] if i < len(av) else None)
            new = _plaque_site_label(bv[i] if i < len(bv) else None)
            if old != new:
                changes.append(
                    {
                        "path": f"teeth.{fdi}.plaque.{i}",
                        "label": f"{fdi}牙 {PLAQUE_LABELS[i]}PI",
                        "old": old,
                        "new": new,
                    }
                )
    return changes


def diff_patient(before: dict, after: dict) -> list[dict]:
    changes = []
    for field, label in PATIENT_FIELD_LABELS.items():
        if before.get(field) != after.get(field):
            old, new = before.get(field), after.get(field)
            if field == "gender":
                old = GENDER_LABELS.get(old or "", old)
                new = GENDER_LABELS.get(new or "", new)
            if field == "id_card":
                # Never put a full ID number in the audit trail.
                old = f"****{old[-4:]}" if old else "未填写"
                new = f"****{new[-4:]}" if new else "未填写"
            changes.append({"path": field, "label": label, "old": old, "new": new})
    return changes


def patient_state(patient: Patient) -> dict:
    return {
        "name": patient.name,
        "record_no": patient.record_no,
        "gender": patient.gender,
        "birth_date": patient.birth_date,
        "phone": patient.phone or "",
        "id_card": patient.id_card or "",
    }


def summarize(action: str, changes: list[dict], record_no: str = "") -> str:
    prefix = f"患者 {record_no} " if record_no else ""
    if action == "patient.create":
        return f"{prefix}新建患者档案"
    if action == "patient.update":
        return f"{prefix}修改基本信息（{len(changes)} 项）"
    if action == "patient.delete":
        return f"{prefix}删除患者档案"
    if action == "chart.create":
        return f"{prefix}新建牙周检查表"
    if action == "chart.update":
        if changes:
            first = changes[0]
            return f"编辑检查表：{first['label']} {first['old']} → {first['new']}" + (
                f" 等 {len(changes)} 处" if len(changes) > 1 else ""
            )
        return "编辑检查表"
    if action == "chart.delete":
        return f"{prefix}删除牙周检查表"
    if action == "chart.force_overwrite":
        return f"冲突强制覆盖检查表（{len(changes)} 处变化）"
    if action == "chart.dsl_apply":
        return f"DSL 批量录入（{len(changes)} 处变化）"
    if action == "merged_view.create":
        return f"{prefix}新建合并检查视图"
    if action == "merged_view.update":
        return f"编辑合并检查视图（{len(changes)} 项）" if changes else "编辑合并检查视图"
    if action == "merged_view.delete":
        return f"{prefix}删除合并检查视图"
    if action == "lock.takeover":
        return "接管患者编辑"
    if action == "export.qr":
        return "导出检查表二维码"
    if action == "export.perio":
        return "导出检查表 .perio 文件"
    if action == "print":
        return "打印检查表"
    return action


def request_meta(request) -> tuple[Optional[str], Optional[str]]:
    if request is None:
        return None, None
    forwarded = request.headers.get("x-forwarded-for", "")
    ip = forwarded.split(",")[0].strip() if forwarded else None
    if not ip and request.client:
        ip = request.client.host
    ua = request.headers.get("user-agent", "")[:256] or None
    return ip, ua


@asynccontextmanager
async def safe_audit(db: AsyncSession):
    """Run audit writes in a SAVEPOINT; failure never breaks business."""
    try:
        async with db.begin_nested():
            yield
    except Exception:  # noqa: BLE001 - audit must not break business writes
        logger.exception("audit write failed; business write continues")


def _actor(user) -> tuple[Optional[uuid.UUID], str, str]:
    return (
        getattr(user, "id", None),
        getattr(user, "username", "") or "",
        "admin" if getattr(user, "is_admin", False) else "user",
    )


async def record_event(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    user,
    entity_type: str,
    entity_id: Optional[uuid.UUID],
    action: str,
    patient_id: Optional[uuid.UUID] = None,
    chart_id: Optional[uuid.UUID] = None,
    summary: str = "",
    changes: Optional[list] = None,
    metadata: Optional[dict] = None,
    base_version: Optional[int] = None,
    new_version: Optional[int] = None,
    snapshot_id: Optional[uuid.UUID] = None,
    request=None,
) -> AuditEvent:
    actor_id, actor_name, actor_role = _actor(user)
    ip, ua = request_meta(request)
    changes = changes or []
    truncated = len(changes) > MAX_CHANGES
    event = AuditEvent(
        owner_id=owner_id,
        actor_user_id=actor_id,
        actor_name=actor_name,
        actor_role=actor_role,
        patient_id=patient_id,
        chart_id=chart_id,
        entity_type=entity_type,
        entity_id=entity_id,
        action=action,
        summary=summary or summarize(action, changes),
        changes=changes[:MAX_CHANGES],
        event_metadata={**(metadata or {}), **({"truncated": True} if truncated else {})},
        base_version=base_version,
        new_version=new_version,
        snapshot_id=snapshot_id,
        schema_version=SCHEMA_VERSION,
        ip=ip,
        user_agent=ua,
    )
    db.add(event)
    await db.flush()
    return event


async def save_snapshot(
    db: AsyncSession,
    *,
    chart: Chart,
    user,
    reason: str,
    state: Optional[dict] = None,
) -> ChartSnapshot:
    actor_id, _, _ = _actor(user)
    snap = ChartSnapshot(
        owner_id=chart.owner_id,
        patient_id=chart.patient_id,
        chart_id=chart.id,
        version=int(chart.version or 1),
        reason=reason,
        schema_version=SCHEMA_VERSION,
        state=state if state is not None else chart_state(chart),
        created_by=actor_id,
    )
    db.add(snap)
    await db.flush()
    return snap


async def buffer_chart_edit(
    db: AsyncSession,
    *,
    chart: Chart,
    user,
    before: dict,
    after: dict,
    base_version: int,
    source: Optional[str] = None,
    request=None,
) -> None:
    """Coalesce autosave writes: keep the session-start state, advance latest."""
    actor_id, actor_name, _ = _actor(user)
    ip, ua = request_meta(request)
    now = datetime.now(timezone.utc)
    buf = await db.scalar(
        select(EditAuditBuffer).where(
            EditAuditBuffer.chart_id == chart.id,
            EditAuditBuffer.actor_user_id == actor_id,
        )
    )
    if buf is None:
        buf = EditAuditBuffer(
            chart_id=chart.id,
            owner_id=chart.owner_id,
            patient_id=chart.patient_id,
            actor_user_id=actor_id,
            actor_name=actor_name,
            base_version=base_version,
            base_state=before,
            latest_state=after,
            latest_version=int(chart.version or 1),
            source=source or "",
            first_saved_at=now,
            last_saved_at=now,
            ip=ip,
            user_agent=ua,
        )
        db.add(buf)
    else:
        buf.latest_state = after
        buf.latest_version = int(chart.version or 1)
        buf.last_saved_at = now
        if source:
            buf.source = source
        if ip:
            buf.ip = ip
        if ua:
            buf.user_agent = ua
    await db.flush()


async def flush_buffer(db: AsyncSession, buf: EditAuditBuffer, *, user=None, request=None) -> None:
    """Emit one net-diff event for a buffered session (no-op if net zero)."""
    changes = diff_chart_states(buf.base_state or {}, buf.latest_state or {})
    if changes:
        ip, ua = request_meta(request)
        event = AuditEvent(
            owner_id=buf.owner_id,
            actor_user_id=buf.actor_user_id,
            actor_name=buf.actor_name,
            actor_role="admin" if getattr(user, "is_admin", False) else "user",
            patient_id=buf.patient_id,
            chart_id=buf.chart_id,
            entity_type="chart",
            entity_id=buf.chart_id,
            action="chart.update",
            summary=summarize("chart.update", changes),
            changes=changes[:MAX_CHANGES],
            event_metadata={
                **({"source": buf.source} if buf.source else {}),
                **build_chart_dsl_patch(buf.base_state or {}, buf.latest_state or {}),
                **({"truncated": True} if len(changes) > MAX_CHANGES else {}),
            },
            base_version=buf.base_version,
            new_version=buf.latest_version,
            schema_version=SCHEMA_VERSION,
            ip=ip or buf.ip,
            user_agent=ua or buf.user_agent,
        )
        db.add(event)
    await db.delete(buf)
    await db.flush()


async def flush_chart_buffers(
    db: AsyncSession, chart_id: uuid.UUID, *, user=None, request=None, expired_only: bool = False
) -> None:
    rows = (
        await db.execute(select(EditAuditBuffer).where(EditAuditBuffer.chart_id == chart_id))
    ).scalars().all()
    now = datetime.now(timezone.utc)
    for buf in rows:
        if expired_only and not _buffer_expired(buf, now):
            continue
        await flush_buffer(db, buf, user=user, request=request)


async def flush_patient_buffers(
    db: AsyncSession, patient_id: uuid.UUID, *, user=None, request=None, expired_only: bool = False
) -> None:
    rows = (
        await db.execute(select(EditAuditBuffer).where(EditAuditBuffer.patient_id == patient_id))
    ).scalars().all()
    now = datetime.now(timezone.utc)
    for buf in rows:
        if expired_only and not _buffer_expired(buf, now):
            continue
        await flush_buffer(db, buf, user=user, request=request)


def _buffer_expired(buf: EditAuditBuffer, now: datetime) -> bool:
    last = buf.last_saved_at
    first = buf.first_saved_at
    if last is not None and last.tzinfo is None:
        last = last.replace(tzinfo=timezone.utc)
    if first is not None and first.tzinfo is None:
        first = first.replace(tzinfo=timezone.utc)
    return (last is not None and now - last >= BUFFER_IDLE) or (
        first is not None and now - first >= BUFFER_MAX_AGE
    )


def event_body(event: AuditEvent, *, include_env: bool) -> dict:
    body = {
        "id": str(event.id),
        "occurred_at": event.occurred_at.isoformat() if event.occurred_at else None,
        "actor_name": event.actor_name,
        "actor_role": event.actor_role,
        "patient_id": str(event.patient_id) if event.patient_id else None,
        "chart_id": str(event.chart_id) if event.chart_id else None,
        "entity_type": event.entity_type,
        "action": event.action,
        "summary": event.summary,
        "changes": event.changes or [],
        "metadata": event.event_metadata or {},
        "base_version": event.base_version,
        "new_version": event.new_version,
        "snapshot_id": str(event.snapshot_id) if event.snapshot_id else None,
    }
    if include_env:
        body["ip"] = event.ip
        body["user_agent"] = event.user_agent
    return body
