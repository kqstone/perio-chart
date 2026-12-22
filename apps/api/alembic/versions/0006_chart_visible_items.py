"""per-chart visible entry items (public schema)

Revision ID: 0006_chart_visible_items
Revises: 0005_patient_edit_locks
Create Date: 2026-12-22

charts.visible_items holds the entry items shown for that chart
(subset of pd/gm/bop/pi/mob/furc); NULL means all items. Hidden items
keep their recorded data.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0006_chart_visible_items"
down_revision: Union[str, Sequence[str], None] = "0005_patient_edit_locks"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "charts",
        sa.Column("visible_items", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("charts", "visible_items")
