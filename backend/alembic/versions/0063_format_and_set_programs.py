"""A format or a Student Outcome set can be for several programs (V-113).

Two link tables replace the single optional program of each. A format's link
is kept per version row (like its title and old program), so every version of
a family carries the same programs. No link row means "every program", the
same meaning an empty program had before.

Existing rows keep their meaning: each non-empty `program_id` becomes one link
row, and an empty one stays without any. The old `program_id` columns stay as
a mirror of the first linked program for readers that predate the tables.

Revision ID: 0063
Revises: 0062
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0063"
down_revision: str | None = "0062"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "rubric_program",
        sa.Column(
            "rubric_id",
            sa.BigInteger(),
            sa.ForeignKey("rubric.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "program_id",
            sa.BigInteger(),
            sa.ForeignKey("program.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index("ix_rubric_program_program_id", "rubric_program", ["program_id"])
    op.create_table(
        "so_set_program",
        sa.Column(
            "so_set_id",
            sa.BigInteger(),
            sa.ForeignKey("so_set.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "program_id",
            sa.BigInteger(),
            sa.ForeignKey("program.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index("ix_so_set_program_program_id", "so_set_program", ["program_id"])
    op.execute(
        "INSERT INTO rubric_program (rubric_id, program_id)"
        " SELECT id, program_id FROM rubric WHERE program_id IS NOT NULL"
    )
    op.execute(
        "INSERT INTO so_set_program (so_set_id, program_id)"
        " SELECT id, program_id FROM so_set WHERE program_id IS NOT NULL"
    )


def downgrade() -> None:
    # Fold back to the single program the old columns can hold: the one they
    # already mirror (the lowest id), so a downgrade loses only the extras.
    op.execute(
        "UPDATE rubric SET program_id = (SELECT MIN(program_id) FROM rubric_program"
        " WHERE rubric_program.rubric_id = rubric.id)"
    )
    op.execute(
        "UPDATE so_set SET program_id = (SELECT MIN(program_id) FROM so_set_program"
        " WHERE so_set_program.so_set_id = so_set.id)"
    )
    op.drop_index("ix_so_set_program_program_id", table_name="so_set_program")
    op.drop_table("so_set_program")
    op.drop_index("ix_rubric_program_program_id", table_name="rubric_program")
    op.drop_table("rubric_program")
