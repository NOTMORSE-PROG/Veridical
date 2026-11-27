"""One check can apply several rubrics (V-099).

`check_run.rubric_id` stays as the primary rubric; this table lists every
rubric a check applies, in order. Each existing check gets its one rubric at
position 0.

Revision ID: 0051
Revises: 0050
"""

import sqlalchemy as sa

from alembic import op

revision = "0051"
down_revision = "0050"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "check_run_rubric",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "check_run_id",
            sa.BigInteger(),
            sa.ForeignKey("check_run.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("rubric_id", sa.BigInteger(), sa.ForeignKey("rubric.id"), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.UniqueConstraint("check_run_id", "rubric_id", name="uq_check_run_rubric_check_run_id"),
    )
    op.create_index("ix_check_run_rubric_check_run_id", "check_run_rubric", ["check_run_id"])
    op.create_index("ix_check_run_rubric_rubric_id", "check_run_rubric", ["rubric_id"])
    op.execute(
        "INSERT INTO check_run_rubric (check_run_id, rubric_id, position) "
        "SELECT id, rubric_id, 0 FROM check_run"
    )


def downgrade():
    op.drop_table("check_run_rubric")
