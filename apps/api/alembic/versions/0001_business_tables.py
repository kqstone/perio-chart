"""business tables: patients, charts, app_settings (+ sync_seq)

Revision ID: 0001_business
Revises:
Create Date: 2026-12-19
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0001_business"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("CREATE SEQUENCE IF NOT EXISTS sync_seq")
    op.create_table(
        "patients",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "server_seq",
            sa.Integer(),
            server_default=sa.text("nextval('sync_seq')"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("record_no", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("gender", sa.String(length=16), server_default="", nullable=False),
        sa.Column("birth_date", sa.String(length=32), server_default="", nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_patients"),
    )
    op.create_index("ix_patients_owner_id", "patients", ["owner_id"])
    op.create_index(
        "ix_patients_owner_deleted_updated",
        "patients",
        ["owner_id", "deleted_at", "updated_at"],
    )
    op.create_index("ix_patients_owner_server_seq", "patients", ["owner_id", "server_seq"])
    op.create_index(
        "uq_patients_owner_record_no",
        "patients",
        ["owner_id", "record_no"],
        unique=True,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )
    op.create_table(
        "charts",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "server_seq",
            sa.Integer(),
            server_default=sa.text("nextval('sync_seq')"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("chart_date", sa.Date(), nullable=False),
        sa.Column("data", postgresql.JSONB(), nullable=False),
        sa.Column("bone_loss_percent", sa.Float(), nullable=True),
        sa.Column("smoking", sa.String(length=16), server_default="", nullable=False),
        sa.Column("systemic", sa.String(length=16), server_default="", nullable=False),
        sa.ForeignKeyConstraint(["patient_id"], ["patients.id"], name="fk_charts_patient_id_patients"),
        sa.PrimaryKeyConstraint("id", name="pk_charts"),
    )
    op.create_index("ix_charts_owner_id", "charts", ["owner_id"])
    op.create_index(
        "ix_charts_owner_deleted_updated", "charts", ["owner_id", "deleted_at", "updated_at"]
    )
    op.create_index("ix_charts_owner_server_seq", "charts", ["owner_id", "server_seq"])
    op.create_index("ix_charts_patient", "charts", ["patient_id"])
    op.create_table(
        "app_settings",
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("value", postgresql.JSONB(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("key", name="pk_app_settings"),
    )


def downgrade() -> None:
    op.drop_table("app_settings")
    op.drop_table("charts")
    op.drop_table("patients")
    op.execute("DROP SEQUENCE IF EXISTS sync_seq")
