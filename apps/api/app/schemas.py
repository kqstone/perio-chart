from __future__ import annotations

import uuid
from datetime import date
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

Gender = Literal["male", "female", ""]
Smoking = Literal["", "none", "light", "heavy"]
Systemic = Literal["", "none", "present"]
PerioItem = Literal["pd", "gm", "bop", "pi", "mob", "furc"]
MergeStrategy = Literal["worst", "latest", "earliest"]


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


class ChartCreatePayload(BaseModel):
    chart_date: Optional[date] = None
    data: dict[str, Any] = Field(default_factory=dict)
    copy_from_chart_id: Optional[uuid.UUID] = None
    bone_loss_percent: Optional[float] = Field(default=None, ge=0, le=100)
    smoking: Optional[Smoking] = None
    systemic: Optional[Systemic] = None
    visible_items: Optional[list[PerioItem]] = Field(default=None, min_length=1, max_length=6)
    # Audit provenance, e.g. "qr_scan" for QR-code import.
    audit_source: Optional[str] = Field(default=None, max_length=32)
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)


class ChartUpdatePayload(BaseModel):
    chart_date: Optional[date] = None
    data: Optional[dict[str, Any]] = None
    bone_loss_percent: Optional[float] = Field(default=None, ge=0, le=100)
    smoking: Optional[Smoking] = None
    systemic: Optional[Systemic] = None
    visible_items: Optional[list[PerioItem]] = Field(default=None, min_length=1, max_length=6)
    # Optimistic lock: when set, the update only applies if the stored
    # version still matches; mismatch returns 409 VERSION_CONFLICT.
    expected_version: Optional[int] = None
    # Patient edit-lease holder (per-tab session id); writes are refused
    # while a different holder's lease is live.
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)
    audit_source: Optional[str] = Field(default=None, max_length=32)
    # True when the user chose "force overwrite" after a version conflict.
    force_overwrite: bool = False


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

    action: Literal["export.qr", "print"]


class AuditPurgePayload(BaseModel):
    """Controlled retention purge (admin only, manual trigger)."""

    audit_days: int = Field(default=1095, ge=30, le=36500)
    risk_days: int = Field(default=1825, ge=30, le=36500)
    snapshot_days: int = Field(default=365, ge=30, le=36500)


class PatientBatchIdsPayload(BaseModel):
    patient_ids: list[uuid.UUID] = Field(min_length=1, max_length=500)
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)


class ExportedChart(BaseModel):
    # Package-local reference (v2) that merged_views.source_refs point
    # at; never a database id. Absent in v1 packages.
    export_id: Optional[str] = Field(default=None, max_length=64)
    chart_date: date
    data: dict[str, Any] = Field(default_factory=dict)
    bone_loss_percent: Optional[float] = Field(default=None, ge=0, le=100)
    smoking: Smoking = ""
    systemic: Systemic = ""
    visible_items: Optional[list[PerioItem]] = Field(default=None, min_length=1, max_length=6)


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
    schema_version: Literal[1, 2] = 1
    exported_at: Optional[str] = None
    patients: list[ExportedPatient] = Field(min_length=1, max_length=500)


class PatientBatchImportPayload(BaseModel):
    package: PatientExportPackage
    conflict_strategy: Literal["skip", "overwrite", "rename"] = "skip"
    lock_holder_id: Optional[str] = Field(default=None, max_length=64)
