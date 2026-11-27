"""Corrections of misread statistics, with each recheck result (V-105).

Revision ID: 0056
Revises: 0050
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0056"
down_revision = "0050"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "flag_stat_correction",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "flag_id",
            sa.BigInteger(),
            sa.ForeignKey("flag.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("instructor_id", sa.BigInteger(), sa.ForeignKey("instructor.id"), nullable=False),
        sa.Column("values", postgresql.JSONB(), nullable=False),
        sa.Column("original_values", postgresql.JSONB(), nullable=False),
        sa.Column("result", postgresql.JSONB(), nullable=False),
        sa.Column("note", sa.Text()),
    )
    op.create_index("ix_flag_stat_correction_flag_id", "flag_stat_correction", ["flag_id"])
    op.create_index(
        "ix_flag_stat_correction_instructor_id", "flag_stat_correction", ["instructor_id"]
    )
    # A correction is history: a newer one is a new row. Updates are refused in
    # the database, as for the audit log. Deletes stay possible so that removing
    # a finding (with its manuscript) still removes its corrections.
    op.execute(
        """
        CREATE FUNCTION flag_stat_correction_block_update() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'flag_stat_correction is append-only';
        END $$
        """
    )
    op.execute(
        """
        CREATE TRIGGER flag_stat_correction_no_update
        BEFORE UPDATE ON flag_stat_correction
        FOR EACH STATEMENT EXECUTE FUNCTION flag_stat_correction_block_update()
        """
    )


def downgrade():
    op.execute("DROP TRIGGER flag_stat_correction_no_update ON flag_stat_correction")
    op.execute("DROP FUNCTION flag_stat_correction_block_update()")
    op.drop_index("ix_flag_stat_correction_instructor_id", table_name="flag_stat_correction")
    op.drop_index("ix_flag_stat_correction_flag_id", table_name="flag_stat_correction")
    op.drop_table("flag_stat_correction")
