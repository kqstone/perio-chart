"""merged views: merged_views table + sync_changelog entity_type

Revision ID: 0010_merged_views
Revises: 0009_desktop_sync_schema
Create Date: 2026-12-25
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0010_merged_views"
down_revision: Union[str, Sequence[str], None] = "0009_desktop_sync_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "merged_views",
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("patient_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("source_ids", postgresql.JSONB(), nullable=False),
        sa.Column("display_date", sa.Date(), nullable=False),
        sa.Column(
            "strategy",
            sa.String(length=16),
            server_default="worst",
            nullable=False,
        ),
        sa.Column("resolutions", postgresql.JSONB(), nullable=False),
        sa.Column("conflict_of_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "version", sa.Integer(), server_default="1", nullable=False
        ),
        sa.Column(
            "server_seq", sa.BigInteger(), server_default="0", nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "strategy IN ('worst', 'latest', 'earliest')",
            name="strategy",
        ),
        sa.ForeignKeyConstraint(
            ["patient_id"],
            ["patients.id"],
            name="fk_merged_views_patient_id_patients",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_merged_views"),
    )
    op.create_index(
        "ix_merged_views_owner_id", "merged_views", ["owner_id"]
    )
    op.create_index(
        "ix_merged_views_owner_patient",
        "merged_views",
        ["owner_id", "patient_id"],
    )
    op.create_index(
        "ix_merged_views_owner_deleted_updated",
        "merged_views",
        ["owner_id", "deleted_at", "updated_at"],
    )
    op.create_index(
        "ix_merged_views_owner_server_seq",
        "merged_views",
        ["owner_id", "server_seq"],
    )
    op.create_index(
        "ix_merged_views_conflict_of_id",
        "merged_views",
        ["conflict_of_id"],
        postgresql_where=sa.text("conflict_of_id IS NOT NULL"),
    )

    op.drop_constraint(
        "ck_sync_changelog_entity_type", "sync_changelog", type_="check"
    )
    op.create_check_constraint(
        "ck_sync_changelog_entity_type",
        "sync_changelog",
        "entity_type IN ('patient', 'chart', 'merged_view', 'app_setting')",
    )


def downgrade() -> None:
    # Merged-view changelog rows cannot survive the narrower check.
    op.execute("DELETE FROM sync_changelog WHERE entity_type = 'merged_view'")
    op.drop_constraint(
        "ck_sync_changelog_entity_type", "sync_changelog", type_="check"
    )
    op.create_check_constraint(
        "ck_sync_changelog_entity_type",
        "sync_changelog",
        "entity_type IN ('patient', 'chart', 'app_setting')",
    )
    op.drop_table("merged_views")
