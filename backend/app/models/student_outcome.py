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
    # NULL means the set is not tied to a program and may tag any rubric.
    program_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("program.id"))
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
