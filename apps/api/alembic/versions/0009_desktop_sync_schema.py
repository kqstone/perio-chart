"""desktop sync schema: 7 new tables, charts.conflict_of_id, server_seq BIGINT

Revision ID: 0009_desktop_sync_schema
Revises: 0008_patient_id_card
Create Date: 2026-12-22
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0009_desktop_sync_schema"
down_revision: Union[str, Sequence[str], None] = "0008_patient_id_card"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "oauth_auth_codes",
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("client_id", sa.String(length=64), nullable=False),
        sa.Column("redirect_uri", sa.String(length=512), nullable=False),
        sa.Column("scope", sa.String(length=255), nullable=False),
        sa.Column("code_challenge", sa.String(length=128), nullable=False),
        sa.Column(
            "code_challenge_method",
            sa.String(length=16),
            server_default="S256",
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("code_hash", name="pk_oauth_auth_codes"),
    )
    op.create_index("ix_oauth_auth_codes_expires_at", "oauth_auth_codes", ["expires_at"])
    op.create_index("ix_oauth_auth_codes_user_id", "oauth_auth_codes", ["user_id"])

    op.create_table(
        "sync_devices",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("client_id", sa.String(length=64), nullable=False),
        sa.Column("device_name", sa.String(length=128), server_default="", nullable=False),
        sa.Column("platform", sa.String(length=32), server_default="", nullable=False),
        sa.Column("app_version", sa.String(length=32), server_default="", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_ip", sa.String(length=64), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_reason", sa.String(length=64), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_sync_devices"),
    )
    op.create_index("ix_sync_devices_owner_active", "sync_devices", ["owner_id", "revoked_at"])

    op.create_table(
        "sync_refresh_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("family_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("device_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("scope", sa.String(length=255), nullable=False),
        sa.Column("replaced_by_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("rotated_request_id", sa.String(length=64), nullable=True),
        sa.Column("grace_response_enc", sa.Text(), nullable=True),
        sa.Column("grace_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("family_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_reason", sa.String(length=64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["device_id"],
            ["sync_devices.id"],
            name="fk_sync_refresh_tokens_device_id_sync_devices",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_sync_refresh_tokens"),
        sa.UniqueConstraint("token_hash", name="uq_sync_refresh_tokens_token_hash"),
    )
    op.create_index("ix_sync_refresh_tokens_family_id", "sync_refresh_tokens", ["family_id"])
    op.create_index(
        "ix_sync_refresh_tokens_owner_device", "sync_refresh_tokens", ["owner_id", "device_id"]
    )
    op.create_index("ix_sync_refresh_tokens_expires_at", "sync_refresh_tokens", ["expires_at"])

    op.create_table(
        "sync_owner_counters",
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("current_seq", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("min_available_seq", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("last_compacted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_pruned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "min_available_seq <= current_seq",
            name="ck_sync_owner_counters_min_le_current",
        ),
        sa.PrimaryKeyConstraint("owner_id", name="pk_sync_owner_counters"),
    )

    op.create_table(
        "sync_changelog",
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("seq", sa.BigInteger(), nullable=False),
        sa.Column("entity_type", sa.String(length=32), nullable=False),
        sa.Column("entity_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("op", sa.String(length=16), nullable=False),
        sa.Column("entity_version", sa.Integer(), nullable=False),
        sa.Column("changed_fields", postgresql.JSONB(), nullable=True),
        sa.Column("source_device_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("client_mutation_id", sa.String(length=64), nullable=True),
        sa.Column(
            "is_conflict_copy",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "entity_type IN ('patient', 'chart', 'app_setting')",
            name="ck_sync_changelog_entity_type",
        ),
        sa.CheckConstraint("op IN ('upsert', 'delete')", name="ck_sync_changelog_op"),
        sa.PrimaryKeyConstraint("owner_id", "seq", name="pk_sync_changelog"),
    )
    op.create_index(
        "ix_sync_changelog_owner_entity_seq",
        "sync_changelog",
        ["owner_id", "entity_type", "entity_id", sa.text("seq DESC")],
    )
    op.create_index(
        "ix_sync_changelog_owner_created_at", "sync_changelog", ["owner_id", "created_at"]
    )
    op.create_index("ix_sync_changelog_created_at", "sync_changelog", ["created_at"])

    op.create_table(
        "sync_idempotency_keys",
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("device_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("mutation_id", sa.String(length=64), nullable=False),
        sa.Column("result_json", postgresql.JSONB(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint(
            "owner_id", "device_id", "mutation_id", name="pk_sync_idempotency_keys"
        ),
    )
    op.create_index("ix_sync_idempotency_keys_expires_at", "sync_idempotency_keys", ["expires_at"])

    op.create_table(
        "user_settings",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("key", sa.String(length=128), nullable=False),
        sa.Column("value", postgresql.JSONB(), nullable=False),
        sa.Column("version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("server_seq", sa.BigInteger(), server_default="0", nullable=False),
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
        sa.PrimaryKeyConstraint("id", name="pk_user_settings"),
        sa.UniqueConstraint("owner_id", "key", name="uq_user_settings_owner_key"),
    )
    op.create_index(
        "ix_user_settings_owner_deleted_updated",
        "user_settings",
        ["owner_id", "deleted_at", "updated_at"],
    )
    op.create_index(
        "ix_user_settings_owner_server_seq", "user_settings", ["owner_id", "server_seq"]
    )

    # charts.conflict_of_id
    op.add_column(
        "charts",
        sa.Column("conflict_of_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index(
        "ix_charts_conflict_of_id",
        "charts",
        ["conflict_of_id"],
        postgresql_where=sa.text("conflict_of_id IS NOT NULL"),
    )

    # Widen server_seq to BIGINT and switch default to 0 (keep sync_seq object).
    op.execute(
        "ALTER TABLE patients ALTER COLUMN server_seq TYPE BIGINT USING server_seq::bigint"
    )
    op.execute("ALTER TABLE patients ALTER COLUMN server_seq SET DEFAULT 0")
    op.execute(
        "ALTER TABLE charts ALTER COLUMN server_seq TYPE BIGINT USING server_seq::bigint"
    )
    op.execute("ALTER TABLE charts ALTER COLUMN server_seq SET DEFAULT 0")

    # Backfill counters for existing owners (do not backfill historical changelog).
    op.execute(
        """
        INSERT INTO sync_owner_counters (owner_id, current_seq, min_available_seq)
        SELECT DISTINCT owner_id, 0, 0 FROM (
          SELECT owner_id FROM patients
          UNION
          SELECT owner_id FROM charts
        ) owners
        ON CONFLICT (owner_id) DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE charts ALTER COLUMN server_seq TYPE INTEGER USING server_seq::integer"
    )
    op.execute("ALTER TABLE charts ALTER COLUMN server_seq SET DEFAULT nextval('sync_seq')")
    op.execute(
        "ALTER TABLE patients ALTER COLUMN server_seq TYPE INTEGER USING server_seq::integer"
    )
    op.execute("ALTER TABLE patients ALTER COLUMN server_seq SET DEFAULT nextval('sync_seq')")

    op.drop_index("ix_charts_conflict_of_id", table_name="charts")
    op.drop_column("charts", "conflict_of_id")

    op.drop_table("user_settings")
    op.drop_table("sync_idempotency_keys")
    op.drop_table("sync_changelog")
    op.drop_table("sync_owner_counters")
    op.drop_table("sync_refresh_tokens")
    op.drop_table("sync_devices")
    op.drop_table("oauth_auth_codes")
