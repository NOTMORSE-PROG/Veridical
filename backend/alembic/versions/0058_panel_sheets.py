"""Panel assignments to groups and panelists' score sheets (V-103, D-039).

`panel_assignment` puts a panelist on a capstone group's panel.
`panel_sheet` is one panelist's sheet for one check, and
`panel_sheet_entry` its rows, one per levelled criterion of every rubric the
check applied. Sheets go with their check run. When a panelist's account
is deleted their sheets stay with no panelist, so submitted grades are kept;
an assignment goes with its group or its panelist, and outlives the
instructor who made it.

Revision ID: 0058
Revises: 0053b
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0058"
down_revision: str | None = "0053b"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _id_and_created() -> list[sa.Column]:
    return [
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "panel_assignment",
        *_id_and_created(),
        sa.Column("group_id", sa.BigInteger(), nullable=False),
        sa.Column("panelist_id", sa.BigInteger(), nullable=False),
        sa.Column("assigned_by", sa.BigInteger(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_panel_assignment")),
        sa.ForeignKeyConstraint(
            ["group_id"],
            ["manuscript_group.id"],
            name=op.f("fk_panel_assignment_group_id_manuscript_group"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["panelist_id"],
            ["instructor.id"],
            name=op.f("fk_panel_assignment_panelist_id_instructor"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["assigned_by"],
            ["instructor.id"],
            name=op.f("fk_panel_assignment_assigned_by_instructor"),
            ondelete="SET NULL",
        ),
        sa.UniqueConstraint("group_id", "panelist_id", name="uq_panel_assignment_group_panelist"),
    )
    op.create_index(op.f("ix_panel_assignment_group_id"), "panel_assignment", ["group_id"])
    op.create_index(op.f("ix_panel_assignment_panelist_id"), "panel_assignment", ["panelist_id"])

    op.create_table(
        "panel_sheet",
        *_id_and_created(),
        sa.Column("check_run_id", sa.BigInteger(), nullable=False),
        sa.Column("panelist_id", sa.BigInteger(), nullable=True),
        sa.Column("status", sa.String(length=20), server_default="draft", nullable=False),
        sa.Column("revision", sa.Integer(), server_default="0", nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reopened_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_panel_sheet")),
        sa.ForeignKeyConstraint(
            ["check_run_id"],
            ["check_run.id"],
            name=op.f("fk_panel_sheet_check_run_id_check_run"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["panelist_id"],
            ["instructor.id"],
            name=op.f("fk_panel_sheet_panelist_id_instructor"),
            ondelete="SET NULL",
        ),
        sa.UniqueConstraint("check_run_id", "panelist_id", name="uq_panel_sheet_run_panelist"),
    )
    op.create_index(op.f("ix_panel_sheet_check_run_id"), "panel_sheet", ["check_run_id"])
    op.create_index(op.f("ix_panel_sheet_panelist_id"), "panel_sheet", ["panelist_id"])

    op.create_table(
        "panel_sheet_entry",
        *_id_and_created(),
        sa.Column("sheet_id", sa.BigInteger(), nullable=False),
        sa.Column("criterion_id", sa.BigInteger(), nullable=False),
        sa.Column("rubric_position", sa.Integer(), nullable=False),
        sa.Column("scope", sa.String(length=32), nullable=False),
        sa.Column("ai_level_name", sa.String(length=300), nullable=True),
        sa.Column("ai_points", sa.Numeric(10, 3), nullable=True),
        sa.Column("ai_snapshot", postgresql.JSONB(), nullable=True),
        sa.Column("level_name", sa.String(length=300), nullable=True),
        sa.Column("points", sa.Numeric(10, 3), nullable=True),
        sa.Column("override_reason", sa.Text(), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_panel_sheet_entry")),
        sa.ForeignKeyConstraint(
            ["sheet_id"],
            ["panel_sheet.id"],
            name=op.f("fk_panel_sheet_entry_sheet_id_panel_sheet"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["criterion_id"],
            ["criterion.id"],
            name=op.f("fk_panel_sheet_entry_criterion_id_criterion"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "sheet_id", "criterion_id", name="uq_panel_sheet_entry_sheet_criterion"
        ),
    )
    op.create_index(op.f("ix_panel_sheet_entry_sheet_id"), "panel_sheet_entry", ["sheet_id"])
    op.create_index(
        op.f("ix_panel_sheet_entry_criterion_id"), "panel_sheet_entry", ["criterion_id"]
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_panel_sheet_entry_criterion_id"), table_name="panel_sheet_entry")
    op.drop_index(op.f("ix_panel_sheet_entry_sheet_id"), table_name="panel_sheet_entry")
    op.drop_table("panel_sheet_entry")
    op.drop_index(op.f("ix_panel_sheet_panelist_id"), table_name="panel_sheet")
    op.drop_index(op.f("ix_panel_sheet_check_run_id"), table_name="panel_sheet")
    op.drop_table("panel_sheet")
    op.drop_index(op.f("ix_panel_assignment_panelist_id"), table_name="panel_assignment")
    op.drop_index(op.f("ix_panel_assignment_group_id"), table_name="panel_assignment")
    op.drop_table("panel_assignment")
