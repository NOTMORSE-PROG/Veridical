"""Account roles and one-time panelist invites (V-100, F9).

The instructor table now holds every account. `role` separates instructors
from panelists, `created_by_instructor_id` records which instructor owns a
panelist, and `deactivated_at` switches an account off without deleting its
history. `account_invite` stores only the SHA-256 of a link's token, so a
copy of the database cannot be used to accept an invite.

Revision ID: 0054
Revises: 0050
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0054"
down_revision: str | None = "0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Existing rows are all instructors, which the server default records.
    op.add_column(
        "instructor",
        sa.Column("role", sa.String(length=20), server_default="instructor", nullable=False),
    )
    op.add_column(
        "instructor", sa.Column("created_by_instructor_id", sa.BigInteger(), nullable=True)
    )
    op.add_column(
        "instructor", sa.Column("deactivated_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_foreign_key(
        op.f("fk_instructor_created_by_instructor_id_instructor"),
        "instructor",
        "instructor",
        ["created_by_instructor_id"],
        ["id"],
        # A panelist can only be managed by the instructor who invited them,
        # so one left behind would be an active account nobody controls.
        ondelete="CASCADE",
    )
    op.create_index(
        op.f("ix_instructor_created_by_instructor_id"), "instructor", ["created_by_instructor_id"]
    )

    op.create_table(
        "account_invite",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("created_by_instructor_id", sa.BigInteger(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_account_invite")),
        sa.UniqueConstraint("token_hash", name=op.f("uq_account_invite_token_hash")),
        sa.ForeignKeyConstraint(
            ["account_id"],
            ["instructor.id"],
            name=op.f("fk_account_invite_account_id_instructor"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by_instructor_id"],
            ["instructor.id"],
            name=op.f("fk_account_invite_created_by_instructor_id_instructor"),
            ondelete="CASCADE",
        ),
    )
    op.create_index(op.f("ix_account_invite_account_id"), "account_invite", ["account_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_account_invite_account_id"), table_name="account_invite")
    op.drop_table("account_invite")
    # Without the role column every remaining row is an instructor. A
    # panelist left in place would come back with a working password and
    # full instructor access, so panelist accounts go first (their sessions
    # go with them).
    op.execute("DELETE FROM instructor WHERE role = 'panelist'")
    op.drop_index(op.f("ix_instructor_created_by_instructor_id"), table_name="instructor")
    op.drop_constraint(
        op.f("fk_instructor_created_by_instructor_id_instructor"), "instructor", type_="foreignkey"
    )
    op.drop_column("instructor", "deactivated_at")
    op.drop_column("instructor", "created_by_instructor_id")
    op.drop_column("instructor", "role")
