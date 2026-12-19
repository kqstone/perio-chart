"""account-kit auth schema (fresh database)

Revision ID: 0001_account
Revises:
Create Date: 2026-12-19

account-kit 0.8.1 ships no Alembic chain; on a fresh database its tables
are created from the kit metadata (same as account_kit.ensure_schema).
Future kit upgrades add a revision here applying the kit's upgrade SQL
(account_kit/sql/upgrade_*.sql) instead of editing this one.
"""

from typing import Sequence, Union

from alembic import op
from sqlalchemy import text

from account_kit.db import Base as AccountBase

revision: str = "0001_account"
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(text("CREATE SCHEMA IF NOT EXISTS auth"))
    AccountBase.metadata.create_all(bind=bind)
    bind.execute(
        text(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_users_single_admin "
            "ON auth.users (is_admin) WHERE is_admin = true"
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    AccountBase.metadata.drop_all(bind=bind)
    bind.execute(text("DROP SCHEMA IF EXISTS auth CASCADE"))
