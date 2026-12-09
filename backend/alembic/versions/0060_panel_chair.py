"""Name one panel chair per capstone group.

The panel's chair records the final result for the group's checks. The chair
is one of the group's own panel assignments, so the mark lives on that row:
removing the assignment removes the chair with it and the group is simply
without one until the instructor names another.

Revision ID: 0060
Revises: 0059
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0060"
down_revision: str | None = "0059"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "panel_assignment",
        sa.Column("is_chair", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    # At most one chair per group, kept by the database so two requests
    # naming different chairs at once cannot both succeed.
    op.create_index(
        "uq_panel_assignment_one_chair",
        "panel_assignment",
        ["group_id"],
        unique=True,
        postgresql_where=sa.text("is_chair"),
    )


def downgrade() -> None:
    op.drop_index("uq_panel_assignment_one_chair", table_name="panel_assignment")
    op.drop_column("panel_assignment", "is_chair")
