"""Comments pinned to places on a check's manuscript (V-104, F10).

One row per comment. `anchor` holds the place (a PDF page region or a Word
paragraph), `page` repeats the PDF page for ordering, and `deleted_at`
marks a deleted comment without removing the row. Comments go with their
check run; when an author's account is deleted the comment stays with no
author.

Revision ID: 0057
Revises: 0054
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0057"
down_revision: str | None = "0054"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "manuscript_comment",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("check_run_id", sa.BigInteger(), nullable=False),
        # NULL once the author's account is deleted: the comment and the
        # audit trail's reference to it stay, shown as a former panel member.
        sa.Column("author_id", sa.BigInteger(), nullable=True),
        sa.Column("page", sa.Integer(), nullable=True),
        sa.Column("anchor", postgresql.JSONB(), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("edited_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_manuscript_comment")),
        sa.ForeignKeyConstraint(
            ["check_run_id"],
            ["check_run.id"],
            name=op.f("fk_manuscript_comment_check_run_id_check_run"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["author_id"],
            ["instructor.id"],
            name=op.f("fk_manuscript_comment_author_id_instructor"),
            ondelete="SET NULL",
        ),
    )
    op.create_index(
        "ix_manuscript_comment_check_run_id_page", "manuscript_comment", ["check_run_id", "page"]
    )
    op.create_index(op.f("ix_manuscript_comment_author_id"), "manuscript_comment", ["author_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_manuscript_comment_author_id"), table_name="manuscript_comment")
    op.drop_index("ix_manuscript_comment_check_run_id_page", table_name="manuscript_comment")
    op.drop_table("manuscript_comment")
