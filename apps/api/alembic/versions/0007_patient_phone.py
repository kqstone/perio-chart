"""patient phone (hospital queue plugin prefill)

Revision ID: 0007_patient_phone
Revises: 0006_chart_visible_items
Create Date: 2026-12-22

patients.phone holds an optional contact phone; '' means unrecorded.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0007_patient_phone"
down_revision: Union[str, Sequence[str], None] = "0006_chart_visible_items"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "patients",
        sa.Column("phone", sa.String(32), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("patients", "phone")
