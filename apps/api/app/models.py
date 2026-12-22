"""Business tables (public schema).

Sync-ready shape even though sync is not implemented yet: UUID primary
keys, soft delete (deleted_at), optimistic-lock version and a global
server_seq sequence for future incremental pull. owner_id is the
account-kit user id (auth.users.id); no cross-schema FK so the account
tables stay owned by account-kit's own migration chain.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any, Optional

from sqlalchemy import (
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Sequence,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base

sync_seq = Sequence("sync_seq")


def _now() -> datetime:
    return datetime.now(timezone.utc)


class SyncColumns:
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    server_seq: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=sync_seq.next_value()
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class Patient(SyncColumns, Base):
    __tablename__ = "patients"
    __table_args__ = (
        Index(
            "uq_patients_owner_record_no",
            "owner_id",
            "record_no",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
        ),
        Index("ix_patients_owner_deleted_updated", "owner_id", "deleted_at", "updated_at"),
        Index("ix_patients_owner_server_seq", "owner_id", "server_seq"),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    record_no: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    gender: Mapped[str] = mapped_column(String(16), nullable=False, default="", server_default="")
    birth_date: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    phone: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    id_card: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")


class Chart(SyncColumns, Base):
    __tablename__ = "charts"
    __table_args__ = (
        Index("ix_charts_owner_deleted_updated", "owner_id", "deleted_at", "updated_at"),
        Index("ix_charts_owner_server_seq", "owner_id", "server_seq"),
        Index("ix_charts_patient", "patient_id"),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patients.id"), nullable=False
    )
    chart_date: Mapped[date] = mapped_column(Date, nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    bone_loss_percent: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    smoking: Mapped[str] = mapped_column(String(16), nullable=False, default="", server_default="")
    systemic: Mapped[str] = mapped_column(String(16), nullable=False, default="", server_default="")
    # Entry items shown for this chart (subset of pd/gm/bop/pi/mob/furc);
    # NULL means all items. Hidden items keep their recorded data.
    visible_items: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)


class PatientEditLock(Base):
    """Web edit lease for one patient (basic info + all charts): opening
    the patient acquires it, the holder may edit, other sessions of the
    same owner open read-only until the lease expires (heartbeat renews
    it) or is released. holder_id is a per-tab session id."""

    __tablename__ = "patient_edit_locks"

    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patients.id", ondelete="CASCADE"), primary_key=True
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    holder_id: Mapped[str] = mapped_column(String(64), nullable=False)
    acquired_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
    heartbeat_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class SsoIdentity(Base):
    """Binding between a local user and an IdP identity (issuer + sub).

    Public schema like the other business tables: the auth schema belongs
    to account-kit's migration chain, so user_id is a plain UUID with no
    cross-schema FK (same convention as Patient.owner_id). One local user
    binds at most one identity per issuer, and one IdP identity binds at
    most one local user.
    """

    __tablename__ = "sso_identities"
    __table_args__ = (
        UniqueConstraint("issuer", "subject", name="uq_sso_identities_issuer_subject"),
        UniqueConstraint("user_id", "issuer", name="uq_sso_identities_user_issuer"),
        Index("ix_sso_identities_user_id", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    issuer: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    email_at_bind: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
    last_login_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)


class SsoState(Base):
    """One-shot OIDC state + PKCE verifier, persisted so restarts and
    multiple workers cannot lose or replay an authorization attempt.

    Only the SHA-256 hash of the state value is stored; the raw state
    exists solely in the authorize redirect and the callback query.
    """

    __tablename__ = "sso_states"
    __table_args__ = (Index("ix_sso_states_expires_at", "expires_at"),)

    state_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    code_verifier: Mapped[str] = mapped_column(String(128), nullable=False)
    nonce: Mapped[str] = mapped_column(String(128), nullable=False)
    redirect_uri: Mapped[str] = mapped_column(String(512), nullable=False)
    mode: Mapped[str] = mapped_column(String(16), nullable=False, default="login", server_default="login")
    bind_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[Any] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )


class AuditEvent(Base):
    """Append-only business audit event (patients/charts). No update or
    delete path exists in the app; a DB trigger enforces it too."""

    __tablename__ = "audit_events"
    __table_args__ = (
        Index("ix_audit_owner_time", "owner_id", "occurred_at"),
        Index("ix_audit_patient_time", "patient_id", "occurred_at"),
        Index("ix_audit_chart_time", "chart_id", "occurred_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    actor_name: Mapped[str] = mapped_column(String(128), nullable=False, default="", server_default="")
    actor_role: Mapped[str] = mapped_column(String(16), nullable=False, default="user", server_default="user")
    patient_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    chart_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    entity_type: Mapped[str] = mapped_column(String(32), nullable=False)
    entity_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    summary: Mapped[str] = mapped_column(String(512), nullable=False, default="", server_default="")
    changes: Mapped[Any] = mapped_column(JSONB, nullable=False, default=list)
    event_metadata: Mapped[Any] = mapped_column("metadata", JSONB, nullable=False, default=dict)
    base_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    new_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    snapshot_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    ip: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)


class ChartSnapshot(Base):
    """Whole-chart snapshot at key nodes (create / pre-delete /
    pre-overwrite), for recovery and version checks."""

    __tablename__ = "chart_snapshots"
    __table_args__ = (Index("ix_snapshots_chart_time", "chart_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    patient_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    chart_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    reason: Mapped[str] = mapped_column(String(32), nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    state: Mapped[Any] = mapped_column(JSONB, nullable=False, default=dict)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )


class EditAuditBuffer(Base):
    """Coalescing buffer for autosave: one row per chart+actor editing
    session, flushed into a single net-diff audit event at boundaries
    (lock release, delete, export/print, idle timeout on timeline read)."""

    __tablename__ = "edit_audit_buffer"
    __table_args__ = (
        UniqueConstraint("chart_id", "actor_user_id", name="uq_edit_buffer_chart_actor"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    chart_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    patient_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    actor_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUID(as_uuid=True), nullable=True)
    actor_name: Mapped[str] = mapped_column(String(128), nullable=False, default="", server_default="")
    base_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    base_state: Mapped[Any] = mapped_column(JSONB, nullable=False, default=dict)
    latest_state: Mapped[Any] = mapped_column(JSONB, nullable=False, default=dict)
    latest_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    first_saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
    last_saved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
    ip: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)
