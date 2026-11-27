"""One check can apply several rubrics (V-099).

`check_run.rubric_id` stays as the primary rubric; this table lists every
rubric a check applies, in order, with the pass mark that applied to it when
the check was started. Each existing check gets its one rubric at position 0.

No rubric has a pass mark of its own before this change, so the pass mark in
force for every existing check is the configured default as it stands when
this migration runs. Writing it down here is what keeps a later change of the
default from rewriting those reports.

Each row also says whether that rubric counts toward the readiness band or is
reported only. Every existing check has one rubric and it decided the band,
so every backfilled row counts.

Revision ID: 0051
Revises: 0050
"""

from decimal import Decimal

import sqlalchemy as sa

from alembic import op
from app.config import get_settings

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
        sa.Column("pass_mark", sa.Numeric(5, 2), nullable=False),
        sa.Column("counts_toward_readiness", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("check_run_id", "rubric_id", name="uq_check_run_rubric_check_run_id"),
        sa.UniqueConstraint("check_run_id", "position", name="uq_check_run_rubric_position"),
    )
    op.create_index("ix_check_run_rubric_check_run_id", "check_run_rubric", ["check_run_id"])
    op.create_index("ix_check_run_rubric_rubric_id", "check_run_rubric", ["rubric_id"])
    default_pass_mark = Decimal(str(get_settings().scoring_rubric_pass_mark_default))
    op.get_bind().execute(
        sa.text(
            "INSERT INTO check_run_rubric "
            "(check_run_id, rubric_id, position, pass_mark, counts_toward_readiness) "
            "SELECT id, rubric_id, 0, :pass_mark, true FROM check_run"
        ),
        {"pass_mark": default_pass_mark},
    )


def downgrade():
    op.drop_table("check_run_rubric")
