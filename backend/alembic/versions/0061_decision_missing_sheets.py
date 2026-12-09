"""Keep the names of the sheets still missing when a result was recorded.

The panel's chair may record the group's result before every panelist has
submitted. The record names who had not, as it stood at that moment, so a
later change to the panel cannot rewrite what the result rested on.

Revision ID: 0061
Revises: 0060
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0061"
down_revision: str | None = "0060"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "readiness_report",
        sa.Column("decision_missing_sheets", postgresql.JSONB(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("readiness_report", "decision_missing_sheets")
