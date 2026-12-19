"""audit tables: audit_events + chart_snapshots + edit_audit_buffer

Revision ID: 0004_audit
Revises: 0003_chart_edit_locks
Create Date: 2026-12-20
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0004_audit"
down_revision: Union[str, Sequence[str], None] = "0003_chart_edit_locks"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "audit_events",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_name", sa.String(length=128), server_default="", nullable=False),
        sa.Column("actor_role", sa.String(length=16), server_default="user", nullable=False),
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("chart_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("entity_type", sa.String(length=32), nullable=False),
        sa.Column("entity_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("action", sa.String(length=64), nullable=False),
        sa.Column("summary", sa.String(length=512), server_default="", nullable=False),
        sa.Column("changes", postgresql.JSONB(), nullable=False),
        sa.Column("metadata", postgresql.JSONB(), nullable=False),
        sa.Column("base_version", sa.Integer(), nullable=True),
        sa.Column("new_version", sa.Integer(), nullable=True),
        sa.Column("snapshot_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("schema_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("ip", sa.String(length=64), nullable=True),
        sa.Column("user_agent", sa.String(length=256), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_audit_owner_time", "audit_events", ["owner_id", "occurred_at"])
    op.create_index("ix_audit_patient_time", "audit_events", ["patient_id", "occurred_at"])
    op.create_index("ix_audit_chart_time", "audit_events", ["chart_id", "occurred_at"])
    op.create_table(
        "chart_snapshots",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("chart_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("reason", sa.String(length=32), nullable=False),
        sa.Column("schema_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("state", postgresql.JSONB(), nullable=False),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_snapshots_chart_time", "chart_snapshots", ["chart_id", "created_at"])
    op.create_table(
        "edit_audit_buffer",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("chart_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_name", sa.String(length=128), server_default="", nullable=False),
        sa.Column("base_version", sa.Integer(), nullable=True),
        sa.Column("base_state", postgresql.JSONB(), nullable=False),
        sa.Column("latest_state", postgresql.JSONB(), nullable=False),
        sa.Column("latest_version", sa.Integer(), nullable=True),
        sa.Column("source", sa.String(length=32), server_default="", nullable=False),
        sa.Column("first_saved_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_saved_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ip", sa.String(length=64), nullable=True),
        sa.Column("user_agent", sa.String(length=256), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("chart_id", "actor_user_id", name="uq_edit_buffer_chart_actor"),
    )
    op.create_index("ix_edit_audit_buffer_chart_id", "edit_audit_buffer", ["chart_id"])
    op.create_index("ix_edit_audit_buffer_patient_id", "edit_audit_buffer", ["patient_id"])
    # Append-only enforcement: audit rows and snapshots cannot be updated
    # or deleted through the database. (Future retention/archival would
    # need a controlled maintenance path that drops these triggers.)
    op.execute(
        """
        CREATE OR REPLACE FUNCTION perio_audit_append_only() RETURNS trigger AS $$
        BEGIN
            RAISE EXCEPTION 'audit tables are append-only';
        END;
        $$ LANGUAGE plpgsql
        """
    )
    op.execute(
        "CREATE TRIGGER trg_audit_events_append_only "
        "BEFORE UPDATE OR DELETE ON audit_events "
        "FOR EACH ROW EXECUTE FUNCTION perio_audit_append_only()"
    )
    op.execute(
        "CREATE TRIGGER trg_chart_snapshots_append_only "
        "BEFORE UPDATE OR DELETE ON chart_snapshots "
        "FOR EACH ROW EXECUTE FUNCTION perio_audit_append_only()"
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_chart_snapshots_append_only ON chart_snapshots")
    op.execute("DROP TRIGGER IF EXISTS trg_audit_events_append_only ON audit_events")
    op.execute("DROP FUNCTION IF EXISTS perio_audit_append_only()")
    op.drop_table("edit_audit_buffer")
    op.drop_table("chart_snapshots")
    op.drop_table("audit_events")
