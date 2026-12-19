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


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    value: Mapped[Any] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_now, server_default=func.now()
    )
