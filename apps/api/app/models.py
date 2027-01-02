"""Business tables (public schema).

Sync-ready shape: UUID primary keys, soft delete (deleted_at),
optimistic-lock version and per-owner monotonic server_seq (allocated
via sync_owner_counters). owner_id is the account-kit user id
(auth.users.id); no cross-schema FK so the account tables stay owned by
account-kit's own migration chain.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any, Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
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
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.db_compat import TZDateTime, UUIDType

# Retained in DB for rollback safety; new writes allocate per-owner seq
# through sync_owner_counters instead of nextval('sync_seq') (SQLite
# standalone uses the same counter table, no sequence needed).
sync_seq = Sequence("sync_seq")


def _now() -> datetime:
    return datetime.now(timezone.utc)


class SyncColumns:
    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    server_seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    deleted_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)


class Patient(SyncColumns, Base):
    __tablename__ = "patients"
    __table_args__ = (
        Index(
            "uq_patients_owner_record_no",
            "owner_id",
            "record_no",
            unique=True,
            postgresql_where=text("deleted_at IS NULL"),
            sqlite_where=text("deleted_at IS NULL"),
        ),
        Index("ix_patients_owner_deleted_updated", "owner_id", "deleted_at", "updated_at"),
        Index("ix_patients_owner_server_seq", "owner_id", "server_seq"),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False, index=True)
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
        Index(
            "ix_charts_conflict_of_id",
            "conflict_of_id",
            postgresql_where=text("conflict_of_id IS NOT NULL"),
            sqlite_where=text("conflict_of_id IS NOT NULL"),
        ),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False, index=True)
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUIDType, ForeignKey("patients.id"), nullable=False
    )
    chart_date: Mapped[date] = mapped_column(Date, nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    bone_loss_percent: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    smoking: Mapped[str] = mapped_column(String(16), nullable=False, default="", server_default="")
    smoking_cigs_per_day: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    systemic: Mapped[str] = mapped_column(String(16), nullable=False, default="", server_default="")
    hba1c: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    # Entry items shown for this chart (subset of pd/gm/bop/pi/mob/furc);
    # NULL means all items. Hidden items keep their recorded data.
    visible_items: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)
    # Set on conflict-copy charts to reference the original chart UUID
    # (no hard self-FK so archive/cleanup ordering stays decoupled).
    conflict_of_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)


class MergedView(SyncColumns, Base):
    """Persisted merged-chart view rule (no derived measurements).

    source_ids is the ordered, de-duplicated list of source chart UUIDs
    (stored as strings); array order is the source order. resolutions
    maps conflict keys to the chosen source chart UUID string.
    conflict_of_id marks a non-active conflict copy: such rows never
    take part in same-source mutual exclusion, patient export or the
    active merged-view list. It references the active/original view
    the copy backs up, or the row itself when the view was demoted
    in place (offline same-source loser / source chart deleted).
    """

    __tablename__ = "merged_views"
    __table_args__ = (
        CheckConstraint(
            "strategy IN ('worst', 'latest', 'earliest')", name="strategy"
        ),
        Index(
            "ix_merged_views_owner_patient", "owner_id", "patient_id"
        ),
        Index(
            "ix_merged_views_owner_deleted_updated",
            "owner_id",
            "deleted_at",
            "updated_at",
        ),
        Index("ix_merged_views_owner_server_seq", "owner_id", "server_seq"),
        Index(
            "ix_merged_views_conflict_of_id",
            "conflict_of_id",
            postgresql_where=text("conflict_of_id IS NOT NULL"),
            sqlite_where=text("conflict_of_id IS NOT NULL"),
        ),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False, index=True)
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUIDType, ForeignKey("patients.id"), nullable=False
    )
    source_ids: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    display_date: Mapped[date] = mapped_column(Date, nullable=False)
    strategy: Mapped[str] = mapped_column(
        String(16), nullable=False, default="worst", server_default="worst"
    )
    resolutions: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict
    )
    conflict_of_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUIDType, nullable=True
    )


class PatientEditLock(Base):
    """Web edit lease for one patient (basic info + all charts): opening
    the patient acquires it, the holder may edit, other sessions of the
    same owner open read-only until the lease expires (heartbeat renews
    it) or is released. holder_id is a per-tab session id."""

    __tablename__ = "patient_edit_locks"

    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUIDType, ForeignKey("patients.id", ondelete="CASCADE"), primary_key=True
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    holder_id: Mapped[str] = mapped_column(String(64), nullable=False)
    acquired_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    heartbeat_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False)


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

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    issuer: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    email_at_bind: Mapped[str] = mapped_column(String(255), nullable=False, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    last_login_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)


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
    bind_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False)
    used_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[Any] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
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

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    occurred_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    actor_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    actor_name: Mapped[str] = mapped_column(String(128), nullable=False, default="", server_default="")
    actor_role: Mapped[str] = mapped_column(String(16), nullable=False, default="user", server_default="user")
    patient_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    chart_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    entity_type: Mapped[str] = mapped_column(String(32), nullable=False)
    entity_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    summary: Mapped[str] = mapped_column(String(512), nullable=False, default="", server_default="")
    changes: Mapped[Any] = mapped_column(JSONB, nullable=False, default=list)
    event_metadata: Mapped[Any] = mapped_column("metadata", JSONB, nullable=False, default=dict)
    base_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    new_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    snapshot_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    ip: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)


class ChartSnapshot(Base):
    """Whole-chart snapshot at key nodes (create / pre-delete /
    pre-overwrite), for recovery and version checks."""

    __tablename__ = "chart_snapshots"
    __table_args__ = (Index("ix_snapshots_chart_time", "chart_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    patient_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    chart_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    reason: Mapped[str] = mapped_column(String(32), nullable=False)
    schema_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    state: Mapped[Any] = mapped_column(JSONB, nullable=False, default=dict)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class EditAuditBuffer(Base):
    """Coalescing buffer for autosave: one row per chart+actor editing
    session, flushed into a single net-diff audit event at boundaries
    (lock release, delete, export/print, idle timeout on timeline read)."""

    __tablename__ = "edit_audit_buffer"
    __table_args__ = (
        UniqueConstraint("chart_id", "actor_user_id", name="uq_edit_buffer_chart_actor"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    chart_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False, index=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    patient_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False, index=True)
    actor_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    actor_name: Mapped[str] = mapped_column(String(128), nullable=False, default="", server_default="")
    base_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    base_state: Mapped[Any] = mapped_column(JSONB, nullable=False, default=dict)
    latest_state: Mapped[Any] = mapped_column(JSONB, nullable=False, default=dict)
    latest_version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="", server_default="")
    first_saved_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=_now)
    last_saved_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=_now)
    ip: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[Optional[str]] = mapped_column(String(256), nullable=True)


# ---- Desktop sync & OAuth tables (public schema) -----------------------


class OAuthAuthCode(Base):
    """One-shot OAuth 2.1 + PKCE authorization code (hashed)."""

    __tablename__ = "oauth_auth_codes"
    __table_args__ = (
        Index("ix_oauth_auth_codes_expires_at", "expires_at"),
        Index("ix_oauth_auth_codes_user_id", "user_id"),
    )

    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    client_id: Mapped[str] = mapped_column(String(64), nullable=False)
    redirect_uri: Mapped[str] = mapped_column(String(512), nullable=False)
    scope: Mapped[str] = mapped_column(String(255), nullable=False)
    code_challenge: Mapped[str] = mapped_column(String(128), nullable=False)
    code_challenge_method: Mapped[str] = mapped_column(
        String(16), nullable=False, default="S256", server_default="S256"
    )
    expires_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False)
    used_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class SyncDevice(Base):
    """Bound desktop device allowed to sync for owner_id."""

    __tablename__ = "sync_devices"
    __table_args__ = (Index("ix_sync_devices_owner_active", "owner_id", "revoked_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    client_id: Mapped[str] = mapped_column(String(64), nullable=False)
    device_name: Mapped[str] = mapped_column(
        String(128), nullable=False, default="", server_default=""
    )
    platform: Mapped[str] = mapped_column(
        String(32), nullable=False, default="", server_default=""
    )
    app_version: Mapped[str] = mapped_column(
        String(32), nullable=False, default="", server_default=""
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    last_seen_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)
    last_ip: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)
    revoked_reason: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class SyncRefreshToken(Base):
    """Rotating desktop refresh token with encrypted weak-network grace cache."""

    __tablename__ = "sync_refresh_tokens"
    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_sync_refresh_tokens_token_hash"),
        Index("ix_sync_refresh_tokens_family_id", "family_id"),
        Index("ix_sync_refresh_tokens_owner_device", "owner_id", "device_id"),
        Index("ix_sync_refresh_tokens_expires_at", "expires_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    family_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    device_id: Mapped[uuid.UUID] = mapped_column(
        UUIDType, ForeignKey("sync_devices.id", ondelete="CASCADE"), nullable=False
    )
    scope: Mapped[str] = mapped_column(String(255), nullable=False)
    replaced_by_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    rotated_request_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    grace_response_enc: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    grace_expires_at: Mapped[Optional[datetime]] = mapped_column(
        TZDateTime, nullable=True
    )
    expires_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False)
    family_expires_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)
    revoked_reason: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class SyncOwnerCounter(Base):
    """Per-owner gapless seq counter locked via SELECT ... FOR UPDATE."""

    __tablename__ = "sync_owner_counters"
    __table_args__ = (
        CheckConstraint("min_available_seq <= current_seq", name="min_le_current"),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    current_seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    min_available_seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    last_compacted_at: Mapped[Optional[datetime]] = mapped_column(
        TZDateTime, nullable=True
    )
    last_pruned_at: Mapped[Optional[datetime]] = mapped_column(
        TZDateTime, nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class SyncChangelog(Base):
    """Incremental sync log keyed by (owner_id, seq)."""

    __tablename__ = "sync_changelog"
    __table_args__ = (
        CheckConstraint(
            "entity_type IN ('patient', 'chart', 'merged_view', 'app_setting')", name="entity_type"
        ),
        CheckConstraint("op IN ('upsert', 'delete')", name="op"),
        Index(
            "ix_sync_changelog_owner_entity_seq",
            "owner_id",
            "entity_type",
            "entity_id",
            text("seq DESC"),
        ),
        Index("ix_sync_changelog_owner_created_at", "owner_id", "created_at"),
        Index("ix_sync_changelog_created_at", "created_at"),
    )

    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    seq: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    entity_type: Mapped[str] = mapped_column(String(32), nullable=False)
    entity_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    op: Mapped[str] = mapped_column(String(16), nullable=False)
    entity_version: Mapped[int] = mapped_column(Integer, nullable=False)
    changed_fields: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB, nullable=True)
    source_device_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    actor_user_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    client_mutation_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    is_conflict_copy: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class SyncIdempotencyKey(Base):
    """Per-(owner, device, mutation_id) push idempotency record."""

    __tablename__ = "sync_idempotency_keys"
    __table_args__ = (Index("ix_sync_idempotency_keys_expires_at", "expires_at"),)

    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    device_id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    mutation_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False)


class UserSetting(Base):
    """Per-owner syncable user preferences (protocol entity_type='app_setting').

    Separate from public.app_settings which holds global site-level switches.
    """

    __tablename__ = "user_settings"
    __table_args__ = (
        UniqueConstraint("owner_id", "key", name="uq_user_settings_owner_key"),
        Index("ix_user_settings_owner_deleted_updated", "owner_id", "deleted_at", "updated_at"),
        Index("ix_user_settings_owner_server_seq", "owner_id", "server_seq"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    key: Mapped[str] = mapped_column(String(128), nullable=False)
    value: Mapped[Any] = mapped_column(JSONB, nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    server_seq: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    deleted_at: Mapped[Optional[datetime]] = mapped_column(TZDateTime, nullable=True)


class DslExtensionPackage(Base):
    """Installed `.pdslx` DSL extension package (admin-managed, site-wide).

    Decision 5B: no `extension_tags` column is added to `charts`; usage is
    recorded solely in `audit_events` metadata.
    """

    __tablename__ = "dsl_extensions"
    __table_args__ = (
        CheckConstraint(
            "scope IN ('selected_users', 'all_users')", name="dsl_ext_scope"
        ),
        CheckConstraint(
            "trust_level IN ('official', 'custom')", name="dsl_ext_trust_level"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False, unique=True, index=True)
    version: Mapped[str] = mapped_column(String(32), nullable=False)
    previous_version: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    manifest_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    package_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    previous_package_sha256: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    trust_level: Mapped[str] = mapped_column(String(16), nullable=False, default="official")
    signing_key_id: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    scope: Mapped[str] = mapped_column(
        String(24), nullable=False, default="selected_users", server_default="selected_users"
    )
    installed_by: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class DslExtensionGrant(Base):
    """Per-user allowlist grant for a DSL extension when scope='selected_users'."""

    __tablename__ = "dsl_extension_grants"
    __table_args__ = (
        UniqueConstraint("extension_id", "user_id", name="uq_dsl_ext_grant_ext_user"),
        Index("ix_dsl_ext_grants_ext", "extension_id"),
        Index("ix_dsl_ext_grants_user", "user_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    granted_by: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class DslExtensionConsent(Base):
    """Append-only informed-consent record (Decision 6B: single checkbox)."""

    __tablename__ = "dsl_extension_consents"
    __table_args__ = (
        CheckConstraint("actor_type IN ('admin', 'user')", name="dsl_ext_consent_actor"),
        Index("ix_dsl_ext_consents_actor_ext", "actor_id", "extension_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True, default=uuid.uuid4)
    actor_type: Mapped[str] = mapped_column(String(16), nullable=False)
    actor_id: Mapped[uuid.UUID] = mapped_column(UUIDType, nullable=False)
    extension_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    extension_version: Mapped[str] = mapped_column(String(32), nullable=False)
    package_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    consent_version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    consent_text_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    ip: Mapped[str] = mapped_column(String(64), nullable=False, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class VoiceAsrGrant(Base):
    """Per-user admin whitelist for server-managed Web/relay voice ASR (D7C).

    Default OFF: users without an enabled row cannot fetch tickets or open
    relay WebSockets, and the Web UI hides the voice entry completely (D9A).
    """

    __tablename__ = "voice_asr_grants"

    user_id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    granted_by: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDType, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )


class VoiceAsrDailyUsage(Base):
    """Cumulative daily relay ASR seconds per user (D7C quota tracking)."""

    __tablename__ = "voice_asr_daily_usage"

    user_id: Mapped[uuid.UUID] = mapped_column(UUIDType, primary_key=True)
    usage_date: Mapped[date] = mapped_column(Date, primary_key=True)
    used_seconds: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    updated_at: Mapped[datetime] = mapped_column(
        TZDateTime, nullable=False, default=_now, server_default=func.now()
    )
