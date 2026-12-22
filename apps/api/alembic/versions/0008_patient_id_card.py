"""patient id_card

Revision ID: 0008_patient_id_card
Revises: 0007_patient_phone
Create Date: 2026-12-22

patients.id_card holds an optional ID card number; '' means unrecorded.
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0008_patient_id_card"
down_revision: Union[str, Sequence[str], None] = "0007_patient_phone"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "patients",
        sa.Column("id_card", sa.String(32), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("patients", "id_card")
