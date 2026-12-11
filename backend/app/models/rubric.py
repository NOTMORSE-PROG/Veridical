import uuid
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Enum,
    ForeignKey,
    Numeric,
    String,
    Table,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, PkCreatedMixin
from app.models.enums import CriterionScope, CriterionType, RubricKind, RubricParseStatus

if TYPE_CHECKING:
    from app.models.instructor import Instructor


class Rubric(Base, PkCreatedMixin):
    """One VERSION of an uploaded required format (F2.4, D-010).

    Re-uploading a format creates a new row sharing rubric_family_id with
    version+1 — never an UPDATE, so old reports keep their exact rubric.
    """

    __tablename__ = "rubric"
    __table_args__ = (UniqueConstraint("rubric_family_id", "version"),)

    instructor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("instructor.id"), index=True)
    rubric_family_id: Mapped[uuid.UUID] = mapped_column(Uuid, server_default=func.gen_random_uuid())
    version: Mapped[int] = mapped_column(server_default="1")
    title: Mapped[str] = mapped_column(String(300))
    # Reference to the stored source document (path/object key), not content.
    source_file: Mapped[str | None] = mapped_column(String(1024))
    # F2.2 validation gate outcome (V-011): "needs_review" means the parse
    # exhausted its retries — `criteria` may be a partial set, never a
    # failed upload. `parse_issues` carries the last attempt's reasons
    # (coverage ratio, duplicates) so the review screen can explain why.
    parse_status: Mapped[RubricParseStatus] = mapped_column(
        Enum(RubricParseStatus, native_enum=False), server_default=RubricParseStatus.parsed.value
    )
    parse_issues: Mapped[list[Any] | None] = mapped_column(JSONB)
    # BUG-566: the same issues, one object each and in the same order, naming
    # the criterion and level an issue is about (see RubricOut).
    parse_issue_details: Mapped[list[Any] | None] = mapped_column(JSONB)
    # BUG-566: the cells and text the decomposer read (never the values
    # withheld from it), so an edit can be rechecked without the model.
    source_snapshot: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # Bumped by every save or activation; a client sends the revision it
    # loaded, and an older one is refused rather than overwriting.
    revision: Mapped[int] = mapped_column(server_default="0")
    # F2.3: nothing runs against a rubric until the instructor confirms
    # (V-012). V-013 generalizes this to "exactly one active version per
    # family" when re-uploads exist; V-012 only ever has one version to
    # activate.
    is_active: Mapped[bool] = mapped_column(Boolean, server_default="false")
    # Deprecated mirror of the first program in `rubric_program` (lowest
    # id), or NULL when the format is for every program. Kept only so older
    # readers keep working; the programs of a format are read from
    # `rubric_program` (see `app/program_links.py`).
    program_id: Mapped[int | None] = mapped_column(BigInteger, ForeignKey("program.id"))
    # V-092: the format's citation recency setting, e.g. {"window_years": 3}.
    # Each field is optional and falls back to the configured default, so
    # NULL means "use the defaults". A family-level attribute like
    # `program_id`, kept equal across versions. Each check records the
    # values it used, so changing this later never rewrites an old report.
    citation_recency: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # V-099: what this rubric grades. A new version starts with the kind and
    # pass mark of the version before it.
    kind: Mapped[RubricKind] = mapped_column(
        Enum(RubricKind, native_enum=False, length=32), server_default=RubricKind.general.value
    )
    # The rating (percent of the rubric's own points) a paper must reach.
    # NULL means the configured default (`scoring_rubric_pass_mark_default`).
    pass_mark: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    # V-101: for a re-uploaded version, which earlier criteria's Student
    # Outcome tags could not be copied over (see rubric/service.py
    # `_carry_from_previous_version`). NULL for a first version.
    tag_carry_report: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

    instructor: Mapped["Instructor"] = relationship(back_populates="rubrics")
    # cascade="all, delete-orphan" + passive_deletes=True: deleting a
    # Rubric deletes its criteria too, via Postgres's own ON DELETE
    # CASCADE (the FK below) rather than SQLAlchemy first UPDATE-ing
    # each child's FK to NULL in Python — which fails outright since
    # rubric_id is NOT NULL. `passive_deletes` alone (no delete cascade)
    # still tried the NULL-out for any already-loaded children; found
    # live deleting a rubric via delete_rubric (V-013).
    criteria: Mapped[list["Criterion"]] = relationship(
        back_populates="rubric",
        order_by="Criterion.position",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )


class Criterion(Base, PkCreatedMixin):
    """One checkable requirement decomposed from a rubric (F2.1)."""

    __tablename__ = "criterion"

    # Criteria are part of their rubric version; they go when it goes.
    rubric_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("rubric.id", ondelete="CASCADE"), index=True
    )
    # native_enum=False → plain VARCHAR: no Postgres enum type to migrate
    # when members change (same for every enum column in the schema).
    type: Mapped[CriterionType] = mapped_column(Enum(CriterionType, native_enum=False))
    text: Mapped[str] = mapped_column(Text)
    # What evidence satisfies the criterion, as parsed/edited (F2.3).
    evidence: Mapped[str | None] = mapped_column(Text)
    weight: Mapped[Decimal] = mapped_column(Numeric(8, 3))
    position: Mapped[int]
    # V-069 AC1/AC3: a graded performance scale's own named levels, as
    # STRUCTURED data -- `[{"level": 1, "name": "Beginner", "descriptor":
    # "...", "points": 1.0}, ...]`, ascending. NULL/empty = an ordinary
    # pass/fail criterion (the common case, and every criterion before
    # this column existed) -- nothing downstream (grading, scoring,
    # export) branches on a global flag, only on whether THIS criterion
    # carries levels, so a rubric mixing levelled and pass/fail criteria
    # (ticket edge case) grades each one against its own vocabulary.
    levels: Mapped[list[dict[str, Any]] | None] = mapped_column(JSONB)
    # V-099: a presentation criterion is graded by people at the defense.
    # It is never sent to the model and gets no automatic result.
    scope: Mapped[CriterionScope] = mapped_column(
        Enum(CriterionScope, native_enum=False, length=32),
        server_default=CriterionScope.paper.value,
    )

    rubric: Mapped["Rubric"] = relationship(back_populates="criteria")


# The programs a format is offered for. A family-level setting copied onto
# every version row, like the title. No row for a version means it is offered
# for every program; nothing is guessed. Deleting either side removes the link.
rubric_program = Table(
    "rubric_program",
    Base.metadata,
    Column(
        "rubric_id",
        BigInteger,
        ForeignKey("rubric.id", ondelete="CASCADE"),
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
