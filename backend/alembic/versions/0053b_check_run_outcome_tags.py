"""Each check's own copy of its criteria's Student Outcome tags (V-101).

Reports read Student Outcome labels from this copy, so later edits to an
outcome set or to a format's tags never change a finished report. Checks
that already exist get a copy of the tags as they are today, and one audit
row records that backfill when it copied anything. Also adds when a check's copy was last replaced
by the instructor, and the report of tags a new format version could not
carry over.

Revision ID: 0053b
Revises: 0053
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0053b"
down_revision = "0053"
branch_labels = None
depends_on = None

# Every applied criterion of every check with its current tags. A check
# applies its primary rubric and every rubric listed for it in
# check_run_rubric. Raw SQL because a migration must not import the models.
_BACKFILL = """
INSERT INTO check_run_outcome_tag (
    check_run_id, criterion_id, so_set_id, code, outcome_id, so_set_title, title,
    set_order, outcome_position
)
SELECT DISTINCT
    cr.id, c.id, s.id, o.code, o.id, s.title, o.title,
    DENSE_RANK() OVER (PARTITION BY cr.id ORDER BY s.id), o.position
FROM check_run cr
JOIN criterion c
  ON c.rubric_id = cr.rubric_id
  OR c.rubric_id IN (
      SELECT crr.rubric_id FROM check_run_rubric crr WHERE crr.check_run_id = cr.id
  )
JOIN criterion_student_outcome t ON t.criterion_id = c.id
JOIN student_outcome o ON o.id = t.student_outcome_id
JOIN so_set s ON s.id = o.so_set_id
"""


def upgrade():
    op.create_table(
        "check_run_outcome_tag",
        sa.Column(
            "check_run_id",
            sa.BigInteger(),
            sa.ForeignKey("check_run.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("criterion_id", sa.BigInteger(), nullable=False),
        sa.Column("so_set_id", sa.BigInteger(), nullable=False),
        sa.Column("code", sa.String(64), nullable=False),
        sa.Column(
            "outcome_id",
            sa.BigInteger(),
            sa.ForeignKey("student_outcome.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("so_set_title", sa.String(300), nullable=False),
        sa.Column("title", sa.String(500), nullable=False),
        sa.Column("set_order", sa.Integer(), nullable=False),
        sa.Column("outcome_position", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint(
            "check_run_id",
            "criterion_id",
            "so_set_id",
            "code",
            name="pk_check_run_outcome_tag",
        ),
    )
    op.create_index("ix_check_run_outcome_tag_outcome_id", "check_run_outcome_tag", ["outcome_id"])
    op.add_column(
        "check_run",
        sa.Column("outcome_tags_refreshed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("rubric", sa.Column("tag_carry_report", JSONB(), nullable=True))

    bind = op.get_bind()
    rows = bind.execute(sa.text(_BACKFILL)).rowcount
    runs = bind.execute(
        sa.text("SELECT COUNT(DISTINCT check_run_id) FROM check_run_outcome_tag")
    ).scalar()
    if not rows:
        # Nothing was copied (no check had tagged criteria), so there is no
        # backfill to record, and the audit trail is left exactly as it was.
        return
    bind.execute(
        sa.text(
            "INSERT INTO audit_log (event_type, payload) "
            "VALUES ('so_tag_snapshot_backfilled', CAST(:payload AS jsonb))"
        ),
        {"payload": f'{{"rows": {int(rows or 0)}, "check_runs": {int(runs or 0)}}}'},
    )


def downgrade():
    op.drop_column("rubric", "tag_carry_report")
    op.drop_column("check_run", "outcome_tags_refreshed_at")
    op.drop_table("check_run_outcome_tag")
