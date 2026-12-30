"""DSL extensions tables (dsl_extensions, dsl_extension_grants, dsl_extension_consents).

Decision 5B: no `extension_tags` column is added to `charts`.

Revision ID: 0011_dsl_extensions
Revises: 0010_merged_views
Create Date: 2026-12-30
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0011_dsl_extensions"
down_revision: Union[str, Sequence[str], None] = "0010_merged_views"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "dsl_extensions",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("version", sa.String(length=32), nullable=False),
        sa.Column("previous_version", sa.String(length=32), nullable=True),
        sa.Column("manifest_json", postgresql.JSONB(), nullable=False),
        sa.Column("package_sha256", sa.String(length=64), nullable=False),
        sa.Column("previous_package_sha256", sa.String(length=64), nullable=True),
        sa.Column("trust_level", sa.String(length=16), nullable=False),
        sa.Column("signing_key_id", sa.String(length=64), nullable=False),
        sa.Column(
            "enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
        sa.Column(
            "scope",
            sa.String(length=24),
            server_default="selected_users",
            nullable=False,
        ),
        sa.Column("installed_by", postgresql.UUID(as_uuid=True), nullable=False),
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
        sa.CheckConstraint(
            "scope IN ('selected_users', 'all_users')", name="dsl_ext_scope"
        ),
        sa.CheckConstraint(
            "trust_level IN ('official', 'custom')", name="dsl_ext_trust_level"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("extension_id"),
    )
    op.create_index(
        "ix_dsl_extensions_extension_id", "dsl_extensions", ["extension_id"], unique=True
    )

    op.create_table(
        "dsl_extension_grants",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("granted_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("extension_id", "user_id", name="uq_dsl_ext_grant_ext_user"),
    )
    op.create_index(
        "ix_dsl_ext_grants_ext", "dsl_extension_grants", ["extension_id"]
    )
    op.create_index("ix_dsl_ext_grants_user", "dsl_extension_grants", ["user_id"])

    op.create_table(
        "dsl_extension_consents",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("actor_type", sa.String(length=16), nullable=False),
        sa.Column("actor_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("extension_id", sa.String(length=64), nullable=False),
        sa.Column("extension_version", sa.String(length=32), nullable=False),
        sa.Column("package_sha256", sa.String(length=64), nullable=False),
        sa.Column("consent_version", sa.Integer(), nullable=False),
        sa.Column("consent_text_sha256", sa.String(length=64), nullable=False),
        sa.Column("ip", sa.String(length=64), server_default="", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint("actor_type IN ('admin', 'user')", name="dsl_ext_consent_actor"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_dsl_ext_consents_actor_ext",
        "dsl_extension_consents",
        ["actor_id", "extension_id"],
    )
    op.create_index(
        "ix_dsl_ext_consents_extension_id", "dsl_extension_consents", ["extension_id"]
    )


def downgrade() -> None:
    op.drop_table("dsl_extension_consents")
    op.drop_table("dsl_extension_grants")
    op.drop_table("dsl_extensions")
