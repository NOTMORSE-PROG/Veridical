"""Record the owning instructor on audit rows that belong to no manuscript.

Account and set events (a panel member invited, a Student Outcome set
changed, a rubric renamed) have no check run and no manuscript, so the
History screen, which finds an instructor's rows through their manuscripts,
never showed them. New rows carry the instructor here. Rows written before
this column existed stay as they are: the table is append-only, and History
resolves those older rows through the ids in their payload instead.

Revision ID: 0059
Revises: 0058
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0059"
down_revision: str | None = "0058"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # A plain id like check_run_id and manuscript_id: an audit row outlives
    # whatever it names and must never block deleting it.
    op.add_column("audit_log", sa.Column("instructor_id", sa.BigInteger(), nullable=True))
    op.create_index(op.f("ix_audit_log_instructor_id"), "audit_log", ["instructor_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_audit_log_instructor_id"), table_name="audit_log")
    op.drop_column("audit_log", "instructor_id")
