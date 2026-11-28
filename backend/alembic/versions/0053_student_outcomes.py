"""Student Outcome sets, their outcomes, and criterion tags (V-101).

Three new tables and no change to existing rows: rubrics and criteria that
exist before this migration simply carry no tags, and their reports show an
empty Student Outcome roll-up.

Revision ID: 0053
Revises: 0057
"""

import sqlalchemy as sa

from alembic import op

revision = "0053"
down_revision = "0057"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "so_set",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "instructor_id",
            sa.BigInteger(),
            sa.ForeignKey("instructor.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column(
            "program_id",
            sa.BigInteger(),
            sa.ForeignKey("program.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_index("ix_so_set_instructor_id", "so_set", ["instructor_id"])

    op.create_table(
        "student_outcome",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "so_set_id",
            sa.BigInteger(),
            sa.ForeignKey("so_set.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("code", sa.String(64), nullable=False),
        sa.Column("title", sa.String(500), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("position", sa.Integer(), nullable=False),
        # Checked at commit, so one save can swap two outcomes' codes.
        sa.UniqueConstraint(
            "so_set_id",
            "code",
            name="uq_student_outcome_so_set_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )
    op.create_index("ix_student_outcome_so_set_id", "student_outcome", ["so_set_id"])

    op.create_table(
        "criterion_student_outcome",
        sa.Column(
            "criterion_id",
            sa.BigInteger(),
            sa.ForeignKey("criterion.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "student_outcome_id",
            sa.BigInteger(),
            sa.ForeignKey("student_outcome.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index(
        "ix_criterion_student_outcome_student_outcome_id",
        "criterion_student_outcome",
        ["student_outcome_id"],
    )


def downgrade():
    op.drop_table("criterion_student_outcome")
    op.drop_table("student_outcome")
    op.drop_table("so_set")
