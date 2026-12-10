"""Keep the panel's points as they stood when a result was recorded.

The official points of a rubric are the mean of the submitted score sheets.
Once the panel's chair records the result, those points are written down with
it, so adding or removing a panelist (or switching an account off) later
cannot move what the result rested on. Reopening the result clears them.

Revision ID: 0062
Revises: 0061
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0062"
down_revision: str | None = "0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "readiness_report",
        sa.Column("decision_panel_snapshot", postgresql.JSONB(none_as_null=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("readiness_report", "decision_panel_snapshot")
