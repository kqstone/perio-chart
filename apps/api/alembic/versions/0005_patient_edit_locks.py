"""patient-level edit locks (replace chart-level lease, public schema)

Revision ID: 0005_patient_edit_locks
Revises: 0004_audit
Create Date: 2026-12-20

The edit lease moves from one chart to the whole patient (basic info +
all charts). Leases are ephemeral (90s TTL, heartbeat-renewed), so the
old chart_edit_locks rows carry no data worth migrating: the table is
dropped and any in-flight editor simply re-acquires a patient lease on
its next heartbeat/open. Deploy api+web together; the old chart lock
endpoints are gone.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0005_patient_edit_locks"
down_revision: Union[str, Sequence[str], None] = "0004_audit"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "patient_edit_locks",
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("holder_id", sa.String(length=64), nullable=False),
        sa.Column(
            "acquired_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "heartbeat_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["patient_id"], ["patients.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("patient_id"),
    )
    op.drop_table("chart_edit_locks")


def downgrade() -> None:
    op.create_table(
        "chart_edit_locks",
        sa.Column("chart_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("holder_id", sa.String(length=64), nullable=False),
        sa.Column(
            "acquired_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "heartbeat_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["chart_id"], ["charts.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("chart_id"),
    )
    op.drop_table("patient_edit_locks")
