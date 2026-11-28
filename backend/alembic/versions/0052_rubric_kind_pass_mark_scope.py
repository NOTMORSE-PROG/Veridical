"""A rubric's kind and pass mark, and whether a criterion is about the paper
or the presentation (V-099).

Existing rubrics become `general` with no pass mark of their own (the
configured default applies), and existing criteria are about the paper, so
nothing already checked changes.

Revision ID: 0052
Revises: 0051
"""

import sqlalchemy as sa

from alembic import op

revision = "0052"
down_revision = "0051"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "rubric",
        sa.Column("kind", sa.String(32), server_default="general", nullable=False),
    )
    op.add_column("rubric", sa.Column("pass_mark", sa.Numeric(5, 2), nullable=True))
    op.add_column(
        "criterion",
        sa.Column("scope", sa.String(32), server_default="paper", nullable=False),
    )


def downgrade():
    op.drop_column("criterion", "scope")
    op.drop_column("rubric", "pass_mark")
    op.drop_column("rubric", "kind")
