"""Panel assignments and score sheets (V-103, D-039).

A panelist is assigned to a capstone group, not to one check, so every
finished check of that group's manuscripts reaches its panel. Each panelist
keeps one score sheet per check: one row per levelled criterion of every
rubric the check applied, pre-filled from the stored grading result where
there is one. The panelist confirms every row and submits; the system never
does either.
"""

from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, PkCreatedMixin
from app.models.enums import CriterionScope, PanelSheetStatus


class PanelAssignment(Base, PkCreatedMixin):
    __tablename__ = "panel_assignment"
    __table_args__ = (
        UniqueConstraint("group_id", "panelist_id", name="uq_panel_assignment_group_panelist"),
        # At most one chair per group; the database holds the rule so two
        # requests naming different chairs cannot both succeed.
        Index(
            "uq_panel_assignment_one_chair",
            "group_id",
            unique=True,
            postgresql_where=text("is_chair"),
        ),
    )

    group_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("manuscript_group.id", ondelete="CASCADE"), index=True
    )
    panelist_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="CASCADE"), index=True
    )
    # NULL once the instructor who made the assignment is deleted.
    assigned_by: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="SET NULL")
    )
    # The panelist who records the group's final result. Removing the
    # assignment removes the mark with it, leaving the group without a chair.
    is_chair: Mapped[bool] = mapped_column(Boolean, server_default=text("false"), default=False)


class PanelSheet(Base, PkCreatedMixin):
    __tablename__ = "panel_sheet"
    __table_args__ = (
        UniqueConstraint("check_run_id", "panelist_id", name="uq_panel_sheet_run_panelist"),
    )

    check_run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_run.id", ondelete="CASCADE"), index=True
    )
    # NULL once the panelist's account is deleted: the sheet, and a
    # submitted grade, are kept and shown as a former panel member's.
    panelist_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="SET NULL"), index=True
    )
    status: Mapped[PanelSheetStatus] = mapped_column(
        Enum(PanelSheetStatus, native_enum=False, length=20),
        server_default=PanelSheetStatus.draft.value,
    )
    # Bumped by every change; a client sends the revision it loaded and an
    # older one is refused rather than overwriting someone's newer edit.
    revision: Mapped[int] = mapped_column(Integer, server_default="0")
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reopened_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PanelSheetEntry(Base, PkCreatedMixin):
    __tablename__ = "panel_sheet_entry"
    __table_args__ = (
        UniqueConstraint("sheet_id", "criterion_id", name="uq_panel_sheet_entry_sheet_criterion"),
    )

    sheet_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("panel_sheet.id", ondelete="CASCADE"), index=True
    )
    criterion_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("criterion.id", ondelete="CASCADE"), index=True
    )
    # The rubric's place in the check's order, so the sheet reads in the
    # same sections as the report.
    rubric_position: Mapped[int] = mapped_column(Integer)
    scope: Mapped[CriterionScope] = mapped_column(
        Enum(CriterionScope, native_enum=False, length=32)
    )
    # What the stored grading result proposed, copied when the sheet was
    # made. NULL for presentation rows (the system never sees the defense)
    # and for paper rows the system left undecided.
    ai_level_name: Mapped[str | None] = mapped_column(String(300))
    ai_points: Mapped[Decimal | None] = mapped_column(Numeric(10, 3))
    ai_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # The panelist's own level; NULL until a level is chosen or accepted.
    level_name: Mapped[str | None] = mapped_column(String(300))
    points: Mapped[Decimal | None] = mapped_column(Numeric(10, 3))
    # Required whenever `level_name` differs from the proposal. People's own
    # words: never copied into audit payloads or logs.
    override_reason: Mapped[str | None] = mapped_column(Text)
    # When the panelist confirmed this row's level: by choosing a level, or
    # by accepting the suggestions. A pre-filled row starts unconfirmed, so a
    # suggestion never counts as the panelist's grade until they say so.
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
