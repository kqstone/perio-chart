from __future__ import annotations

import copy
import uuid
from datetime import date
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Gender = Literal["male", "female", ""]
Smoking = Literal["", "none", "light", "heavy"]
Systemic = Literal["", "none", "present"]
PerioItem = Literal["pd", "gm", "bop", "pi", "mob", "furc", "ktw", "sup"]
MergeStrategy = Literal["worst", "latest", "earliest"]

TOOTH_TYPES = frozenset({"natural", "implant", "crown", "bridge", "removable", "missing"})
VALID_FDI_TEETH = tuple(
    str(fdi)
    for fdi in (
        18, 17, 16, 15, 14, 13, 12, 11,
        21, 22, 23, 24, 25, 26, 27, 28,
        48, 47, 46, 45, 44, 43, 42, 41,
        31, 32, 33, 34, 35, 36, 37, 38,
    )
)


def _default_blank_tooth(tooth_type: str = "natural") -> dict[str, Any]:
    return {
        "tooth_type": tooth_type,
        "mobility": None,
        "probing_depth_buccal": [None, None, None],
        "bleeding_buccal": None,
        "recession_buccal": [None, None, None],
        "probing_depth_lingual": [None, None, None],
        "bleeding_lingual": None,
        "recession_lingual": [None, None, None],
        "furcation_buccal": None,
        "furcation_lingual": None,
        "plaque": [None, None, None, None],
        "keratinized_tissue_width": None,
        "suppuration_buccal": None,
        "suppuration_lingual": None,
    }


def apply_inherited_tooth_types(
    base_data: Optional[dict[str, Any]],
    source_data: Optional[dict[str, Any]],
) -> dict[str, Any]:
    """Deep-copy base_data and overlay only valid tooth_type values for valid FDI teeth."""
    result: dict[str, Any] = copy.deepcopy(base_data) if isinstance(base_data, dict) else {}
    src = source_data if isinstance(source_data, dict) else {}
    for fdi in VALID_FDI_TEETH:
        src_tooth = src.get(fdi)
        raw_type = src_tooth.get("tooth_type") if isinstance(src_tooth, dict) else None
        is_valid = isinstance(raw_type, str) and raw_type in TOOTH_TYPES
        if fdi in result and isinstance(result[fdi], dict):
            result[fdi]["tooth_type"] = raw_type if is_valid else "natural"
        elif is_valid:
            result[fdi] = _default_blank_tooth(raw_type)
    return result


PD_MIN = 0
PD_MAX = 19
GM_MIN = -19
GM_MAX = 19
MOB_MIN = 0
MOB_MAX = 3
FURC_MIN = 0
FURC_MAX = 4


def _is_strict_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def validate_chart_data_metrics(data: dict[str, Any]) -> dict[str, Any]:
    """Validate ToothData metric fields on write payloads without breaking legacy omitted keys."""
    for fdi, tooth in data.items():
        if not isinstance(tooth, dict):
            continue
        if "tooth_type" in tooth and tooth["tooth_type"] is not None:
            if not isinstance(tooth["tooth_type"], str) or tooth["tooth_type"] not in TOOTH_TYPES:
                raise ValueError(f"牙位 {fdi} 的 tooth_type 不合法: {tooth['tooth_type']}")
        for field in ("probing_depth_buccal", "probing_depth_lingual"):
            if field in tooth and tooth[field] is not None:
                arr = tooth[field]
                if not isinstance(arr, list) or len(arr) != 3 or not all(
                    item is None or (_is_strict_int(item) and PD_MIN <= item <= PD_MAX)
                    for item in arr
                ):
                    raise ValueError(
                        f"牙位 {fdi} 的 {field} 须为长度为 3 的 {PD_MIN}-{PD_MAX} 整数或 null 数组"
                    )
        for field in ("recession_buccal", "recession_lingual"):
            if field in tooth and tooth[field] is not None:
                arr = tooth[field]
                if not isinstance(arr, list) or len(arr) != 3 or not all(
                    item is None or (_is_strict_int(item) and GM_MIN <= item <= GM_MAX)
                    for item in arr
                ):
                    raise ValueError(
                        f"牙位 {fdi} 的 {field} 须为长度为 3 的 {GM_MIN}-{GM_MAX} 整数或 null 数组"
                    )
        if "mobility" in tooth and tooth["mobility"] is not None:
            mob = tooth["mobility"]
            if not _is_strict_int(mob) or not (MOB_MIN <= mob <= MOB_MAX):
                raise ValueError(f"牙位 {fdi} 的 mobility 须为 {MOB_MIN}-{MOB_MAX} 整数或 null")
        for field in ("furcation_buccal", "furcation_lingual"):
            if field in tooth and tooth[field] is not None:
                arr = tooth[field]
                if not isinstance(arr, list) or not (1 <= len(arr) <= 2) or not all(
                    item is None or (_is_strict_int(item) and FURC_MIN <= item <= FURC_MAX)
                    for item in arr
                ):
                    raise ValueError(
                        f"牙位 {fdi} 的 {field} 须为长度 1-2 的 {FURC_MIN}-{FURC_MAX} 整数或 null 数组"
                    )
        if "keratinized_tissue_width" in tooth:
            ktw = tooth["keratinized_tissue_width"]
            if ktw is not None:
                if not _is_strict_int(ktw) or ktw < 0 or ktw > 15:
                    raise ValueError(
                        f"牙位 {fdi} 的 keratinized_tissue_width 须为 0-15 整数或 null"
                    )
        for field in (
            "bleeding_buccal",
            "bleeding_lingual",
            "suppuration_buccal",
            "suppuration_lingual",
        ):
            if field in tooth:
                val = tooth[field]
                if val is not None:
                    if (
                        not isinstance(val, list)
                        or len(val) != 3
                        or not all(isinstance(item, bool) for item in val)
                    ):
                        raise ValueError(f"牙位 {fdi} 的 {field} 须为长度为 3 的布尔数组或 null")
        if "plaque" in tooth:
            plq = tooth["plaque"]
            if plq is not None:
                if (
                    not isinstance(plq, list)
                    or len(plq) != 4
                    or not all(item is None or isinstance(item, bool) for item in plq)
                ):
                    raise ValueError(f"牙位 {fdi} 的 plaque 须为长度为 4 的布尔或 null 数组")
    return data


def preserve_optional_metric_fields(
    existing_data: Optional[dict[str, Any]],
    incoming_data: dict[str, Any],
) -> dict[str, Any]:
    """Protect optional/new metrics from being silently wiped by older clients omitting unknown keys.

    - Missing teeth (`tooth_type == 'missing'`) are NOT preserved (missing clears KTW/BOP/SUP/PI).
    - Explicit `null` is preserved as `null` (unified unrecorded/unexamined representation;
      never popped or deleted).
    - Omitted key (not present in incoming tooth dict) preserves the existing stored value.
    """
    if not isinstance(existing_data, dict):
        return incoming_data
    merged: dict[str, Any] = {}
    for fdi, tooth in incoming_data.items():
        if not isinstance(tooth, dict):
            merged[fdi] = tooth
            continue
        next_tooth = dict(tooth)
        old_tooth = existing_data.get(fdi)
        is_missing = next_tooth.get("tooth_type") == "missing"
        if isinstance(old_tooth, dict) and not is_missing:
            if "keratinized_tissue_width" not in next_tooth and "keratinized_tissue_width" in old_tooth:
                next_tooth["keratinized_tissue_width"] = old_tooth["keratinized_tissue_width"]
            for field in (
                "bleeding_buccal",
                "bleeding_lingual",
                "suppuration_buccal",
                "suppuration_lingual",
                "plaque",
            ):
                if field not in next_tooth and isinstance(old_tooth.get(field), list):
                    next_tooth[field] = list(old_tooth[field])
        merged[fdi] = next_tooth
    return merged


class PatientPayload(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    gender: Gender = ""
    birth_date: str = Field(default="", max_length=32)
    record_no: str = Field(default="", max_length=64)
    phone: str = Field(default="", max_length=32)
    id_card: str = Field(default="", max_length=32)


class PatientUpdatePayload(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=128)
    gender: Optional[Gender] = None
    birth_date: Optional[str] = Field(default=None, max_length=32)
    record_no: Optional[str] = Field(default=None, max_length=64)
    phone: Optional[str] = Field(default=None, max_length=32)
    id_card: Optional[str] = Field(default=None, max_length=32)
    # Optimistic lock for basic info, same contract as chart updates.
    expected_version: Optional[int] = None
    # Patient edit-lease holder (per-tab session id).
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)


class DslAuditExtensionItem(BaseModel):
    """Per-extension audit provenance recorded in `chart.dsl_apply` metadata (Decision 5B)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=3, max_length=64, pattern=r"^[a-z0-9][a-z0-9-]{2,47}$")
    version: str = Field(min_length=1, max_length=32)
    package_sha256: Optional[str] = Field(default=None, pattern=r"^[0-9a-fA-F]{64}$")
    impact: Literal["none", "derived", "synthetic"] = "none"
    patch_count: int = Field(default=0, ge=0, le=100000)


class DslAuditMeta(BaseModel):
    """Non-PII audit metadata attached to PerioDSL chart writes."""

    model_config = ConfigDict(extra="forbid")

    dsl_version: int = Field(default=2, ge=1, le=99)
    dsl_source: Literal["manual", "llm", "voice"] = "manual"
    patch_count: Optional[int] = Field(default=None, ge=0, le=100000)
    dsl_sha256: Optional[str] = Field(default=None, pattern=r"^[0-9a-fA-F]{64}$")
    extensions_used: Optional[list[DslAuditExtensionItem]] = Field(default=None, max_length=20)
    synthetic_data: Optional[bool] = None


def smoking_tier_from_cigs(cigs: int) -> str:
    if cigs <= 0:
        return "none"
    if cigs < 20:
        return "light"
    return "heavy"


def _reconcile_pra_detail(
    *,
    smoking: Optional[str],
    smoking_set: bool,
    cigs: Optional[int],
    cigs_set: bool,
    systemic: Optional[str],
    systemic_set: bool,
    hba1c: Optional[float],
    hba1c_set: bool,
) -> tuple[Optional[str], Optional[str]]:
    next_smoking = smoking
    next_systemic = systemic
    if cigs_set and cigs is not None:
        folded = smoking_tier_from_cigs(cigs)
        if smoking_set and smoking not in (None, "") and smoking != folded:
            raise ValueError(
                f"smoking={smoking} 与 smoking_cigs_per_day={cigs}（对应 {folded}）矛盾"
            )
        if not smoking_set or smoking in (None, ""):
            next_smoking = folded
    if hba1c_set and hba1c is not None:
        if systemic_set and systemic == "none":
            raise ValueError(f"systemic=none 与 hba1c={hba1c} 矛盾")
        if not systemic_set or systemic in (None, ""):
            next_systemic = "present"
    return next_smoking, next_systemic


class ChartCreatePayload(BaseModel):
    chart_date: Optional[date] = None
    data: dict[str, Any] = Field(default_factory=dict)
    copy_from_chart_id: Optional[uuid.UUID] = None
    inherit_tooth_types: bool = False
    bone_loss_percent: Optional[float] = Field(default=None, ge=0, le=100)
    smoking: Optional[Smoking] = None
    smoking_cigs_per_day: Optional[int] = Field(default=None, ge=0, le=200)
    systemic: Optional[Systemic] = None
    hba1c: Optional[float] = Field(default=None, ge=3.0, le=20.0)
    visible_items: Optional[list[PerioItem]] = Field(default=None, min_length=1, max_length=8)
    # Audit provenance, e.g. "qr_scan" for QR-code import.
    audit_source: Optional[str] = Field(default=None, max_length=32)
    dsl_meta: Optional[DslAuditMeta] = None
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("data")
    @classmethod
    def _validate_data(cls, value: dict[str, Any]) -> dict[str, Any]:
        return validate_chart_data_metrics(value)

    @model_validator(mode="after")
    def _validate_pra_detail(self) -> "ChartCreatePayload":
        fields = self.model_fields_set
        self.smoking, self.systemic = _reconcile_pra_detail(
            smoking=self.smoking,
            smoking_set="smoking" in fields,
            cigs=self.smoking_cigs_per_day,
            cigs_set="smoking_cigs_per_day" in fields,
            systemic=self.systemic,
            systemic_set="systemic" in fields,
            hba1c=self.hba1c,
            hba1c_set="hba1c" in fields,
        )
        return self


class ChartUpdatePayload(BaseModel):
    chart_date: Optional[date] = None
    data: Optional[dict[str, Any]] = None
    bone_loss_percent: Optional[float] = Field(default=None, ge=0, le=100)
    smoking: Optional[Smoking] = None
    smoking_cigs_per_day: Optional[int] = Field(default=None, ge=0, le=200)
    systemic: Optional[Systemic] = None
    hba1c: Optional[float] = Field(default=None, ge=3.0, le=20.0)
    visible_items: Optional[list[PerioItem]] = Field(default=None, min_length=1, max_length=8)
    # Optimistic lock: when set, the update only applies if the stored
    # version still matches; mismatch returns 409 VERSION_CONFLICT.
    expected_version: Optional[int] = None
    # Patient edit-lease holder (per-tab session id); writes are refused
    # while a different holder's lease is live.
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)
    audit_source: Optional[str] = Field(default=None, max_length=32)
    dsl_meta: Optional[DslAuditMeta] = None
    # True when the user chose "force overwrite" after a version conflict.
    force_overwrite: bool = False

    @field_validator("data")
    @classmethod
    def _validate_data(cls, value: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        if value is not None:
            return validate_chart_data_metrics(value)
        return value

    @model_validator(mode="after")
    def _validate_pra_detail(self) -> "ChartUpdatePayload":
        fields = self.model_fields_set
        self.smoking, self.systemic = _reconcile_pra_detail(
            smoking=self.smoking,
            smoking_set="smoking" in fields,
            cigs=self.smoking_cigs_per_day,
            cigs_set="smoking_cigs_per_day" in fields,
            systemic=self.systemic,
            systemic_set="systemic" in fields,
            hba1c=self.hba1c,
            hba1c_set="hba1c" in fields,
        )
        return self


class MergedViewCreatePayload(BaseModel):
    source_ids: list[uuid.UUID] = Field(min_length=2, max_length=1000)
    # Defaults to the earliest source chart_date when omitted.
    display_date: Optional[date] = None
    strategy: MergeStrategy = "worst"
    resolutions: dict[str, uuid.UUID] = Field(default_factory=dict)
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)


class MergedViewUpdatePayload(BaseModel):
    source_ids: Optional[list[uuid.UUID]] = Field(
        default=None, min_length=2, max_length=1000
    )
    display_date: Optional[date] = None
    strategy: Optional[MergeStrategy] = None
    resolutions: Optional[dict[str, uuid.UUID]] = None
    # Optimistic lock, same contract as chart updates.
    expected_version: Optional[int] = None
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)


class MergedViewDeletePayload(BaseModel):
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)
    expected_version: Optional[int] = None


class LockPayload(BaseModel):
    holder_id: str = Field(min_length=1, max_length=64)
    # Force-takeover a live lease held by another session. Only sent after
    # the explicit confirmation dialog in the web UI.
    force: bool = False


class DeletePayload(BaseModel):
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)


class AdminSettingsPayload(BaseModel):
    allowRegister: Optional[bool] = None
    requireApproval: Optional[bool] = None
    syncChangelogRetentionDays: Optional[int] = Field(default=None, ge=7, le=3650)
    syncEnabled: Optional[bool] = None
    emailCodeRequired: Optional[bool] = None


class AdminResetPasswordPayload(BaseModel):
    password: str = Field(min_length=8)


class AuditEventPayload(BaseModel):
    """Best-effort client-side audit markers (export / print)."""

    action: Literal["export.qr", "export.perio", "print"]


class PackageAuditMeta(BaseModel):
    """Non-PII package transfer audit metadata (never stores raw package or passphrase)."""

    model_config = ConfigDict(extra="forbid")

    export_format: Optional[Literal["perio-pkg-v1", "perio-dsl-v2"]] = None
    import_format: Optional[str] = Field(default=None, max_length=64)
    package_sha256: Optional[str] = Field(default=None, pattern=r"^[0-9a-fA-F]{64}$")
    compressed: Optional[bool] = None
    pii_encrypted: Optional[bool] = None


class AuditPurgePayload(BaseModel):
    """Controlled retention purge (admin only, manual trigger)."""

    audit_days: int = Field(default=1095, ge=30, le=36500)
    risk_days: int = Field(default=1825, ge=30, le=36500)
    snapshot_days: int = Field(default=365, ge=30, le=36500)


class PatientBatchIdsPayload(BaseModel):
    patient_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)
    audit_meta: Optional[PackageAuditMeta] = None


class ExportedChart(BaseModel):
    # Package-local reference (v2) that merged_views.source_refs point
    # at; never a database id. Absent in v1 packages.
    export_id: Optional[str] = Field(default=None, max_length=64)
    chart_date: date
    data: dict[str, Any] = Field(default_factory=dict)
    bone_loss_percent: Optional[float] = Field(default=None, ge=0, le=100)
    smoking: Smoking = ""
    smoking_cigs_per_day: Optional[int] = Field(default=None, ge=0, le=200)
    systemic: Systemic = ""
    hba1c: Optional[float] = Field(default=None, ge=3.0, le=20.0)
    visible_items: Optional[list[PerioItem]] = Field(default=None, min_length=1, max_length=8)

    @field_validator("data")
    @classmethod
    def _validate_data(cls, value: dict[str, Any]) -> dict[str, Any]:
        return validate_chart_data_metrics(value)

    @model_validator(mode="after")
    def _validate_pra_detail(self) -> "ExportedChart":
        fields = self.model_fields_set
        smoking, systemic = _reconcile_pra_detail(
            smoking=self.smoking,
            smoking_set="smoking" in fields,
            cigs=self.smoking_cigs_per_day,
            cigs_set="smoking_cigs_per_day" in fields,
            systemic=self.systemic,
            systemic_set="systemic" in fields,
            hba1c=self.hba1c,
            hba1c_set="hba1c" in fields,
        )
        self.smoking = smoking or ""
        self.systemic = systemic or ""
        return self


class ExportedMergedView(BaseModel):
    source_refs: list[str] = Field(min_length=2, max_length=1000)
    display_date: date
    strategy: MergeStrategy = "worst"
    resolutions: dict[str, str] = Field(default_factory=dict)


class ExportedPatient(BaseModel):
    record_no: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=128)
    gender: Gender = ""
    birth_date: str = Field(default="", max_length=32)
    phone: str = Field(default="", max_length=32)
    id_card: str = Field(default="", max_length=32)
    charts: list[ExportedChart] = Field(default_factory=list, max_length=1000)
    merged_views: list[ExportedMergedView] = Field(
        default_factory=list, max_length=1000
    )


class PatientExportPackage(BaseModel):
    format: Literal["perio-chart-patient-export"] = "perio-chart-patient-export"
    schema_version: Literal[1, 2, 3, 4] = 1
    exported_at: Optional[str] = None
    patients: list[ExportedPatient] = Field(min_length=1, max_length=500)


class PatientBatchImportPayload(BaseModel):
    package: PatientExportPackage
    conflict_strategy: Literal["skip", "overwrite", "rename"] = "skip"
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)
    audit_meta: Optional[PackageAuditMeta] = None
