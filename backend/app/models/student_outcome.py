"""Student Outcome sets and the tags that map criteria to them (V-101, D-040).

A program's Student Outcomes are data the instructor supplies (a CSV or JSON
file, or typed in), never values in code: another school, or the same school
next year, brings its own list without a redeploy.
"""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    String,
    Table,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, PkCreatedMixin


class SoSet(Base, PkCreatedMixin):
    """One instructor's list of Student Outcomes, optionally tied to a program."""

    __tablename__ = "so_set"

    instructor_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("instructor.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(300))
    # Deprecated mirror of the first program in `so_set_program` (lowest id),
    # or NULL when the set is for every program. The programs of a set are
    # read from `so_set_program` (see `app/program_links.py`).
    program_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("program.id", ondelete="SET NULL")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    outcomes: Mapped[list["StudentOutcome"]] = relationship(
        back_populates="so_set",
        order_by="StudentOutcome.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class StudentOutcome(Base, PkCreatedMixin):
    """One outcome in a set. `code` is the label the program prints (SO1,
    "a", PO-3, ...); it is unique within its set. The constraint is checked at
    commit so a save that swaps two codes does not fail halfway through."""

    __tablename__ = "student_outcome"
    __table_args__ = (
        UniqueConstraint(
            "so_set_id",
            "code",
            name="uq_student_outcome_so_set_id",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    so_set_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("so_set.id", ondelete="CASCADE"), index=True
    )
    code: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(500))
    description: Mapped[str | None] = mapped_column(Text)
    position: Mapped[int]

    so_set: Mapped["SoSet"] = relationship(back_populates="outcomes")


# A criterion counts toward each outcome it is tagged with. Deleting either
# side removes the tag; nothing else points at this table.
criterion_student_outcome = Table(
    "criterion_student_outcome",
    Base.metadata,
    Column(
        "criterion_id",
        BigInteger,
        ForeignKey("criterion.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "student_outcome_id",
        BigInteger,
        ForeignKey("student_outcome.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    ),
)


class CheckRunOutcomeTag(Base):
    """The Student Outcome tags of one check's criteria, copied when the check
    starts (V-101). Reports, the share link and the PDF read only this copy,
    so renaming, reordering or removing outcomes later, or retagging the
    format, never changes a finished report. The instructor can replace the
    copy on purpose (`POST /check-runs/{id}/outcome-tags/refresh`).

    Labels are stored as text, not looked up: `outcome_id` is kept for
    traceability and set to NULL if that outcome is removed. These values
    are only ever shown as text; no spreadsheet export exists, so no
    formula escaping is applied when they are stored."""

    __tablename__ = "check_run_outcome_tag"

    check_run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_run.id", ondelete="CASCADE"), primary_key=True
    )
    # Plain id: a version a check applied keeps its criteria, and the copy
    # must never block or follow later changes.
    criterion_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    so_set_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    code: Mapped[str] = mapped_column(String(64), primary_key=True)
    outcome_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("student_outcome.id", ondelete="SET NULL"), index=True
    )
    so_set_title: Mapped[str] = mapped_column(String(300))
    title: Mapped[str] = mapped_column(String(500))
    # Display order: sets in the order of their ids (1, 2, ...) within this
    # check, then each outcome's place in its set.
    set_order: Mapped[int]
    outcome_position: Mapped[int]


# The programs a set is for. No row means the set is not tied to a program
# and may tag any rubric. Deleting a program unties the set from it rather
# than blocking the delete.
so_set_program = Table(
    "so_set_program",
    Base.metadata,
    Column(
        "so_set_id",
        BigInteger,
        ForeignKey("so_set.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "program_id",
        BigInteger,
        ForeignKey("program.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    ),
)
