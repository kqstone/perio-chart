"""Add smoking_cigs_per_day and hba1c columns to charts.

Revision ID: 0012_chart_smoking_cigs_hba1c
Revises: 0011_dsl_extensions
Create Date: 2027-01-01
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0012_chart_smoking_cigs_hba1c"
down_revision: Union[str, Sequence[str], None] = "0011_dsl_extensions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "charts",
        sa.Column("smoking_cigs_per_day", sa.Integer(), nullable=True),
    )
    op.add_column(
        "charts",
        sa.Column("hba1c", sa.Float(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("charts", "hba1c")
    op.drop_column("charts", "smoking_cigs_per_day")
