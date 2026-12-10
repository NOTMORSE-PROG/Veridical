"""One pipeline execution and everything it produces.

check_run is explicit (not implicit in manuscript) so re-runs under a new
rubric version are first-class (Flow E) and every result/flag/report hangs
off exactly one execution.
"""

from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Numeric,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, PkCreatedMixin
from app.models.enums import (
    CheckKind,
    CheckRunStatus,
    FlagSeverity,
    LLMMode,
    ReadinessStatus,
    ReportDecision,
    ResultOutcome,
)


class CheckRun(Base, PkCreatedMixin):
    __tablename__ = "check_run"

    manuscript_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("manuscript.id"), index=True)
    rubric_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("rubric.id"), index=True)
    status: Mapped[CheckRunStatus] = mapped_column(
        Enum(CheckRunStatus, native_enum=False), server_default=CheckRunStatus.queued
    )
    # BUG-049: which LLM backend produced this run's AI-graded results —
    # persisted at creation (never inferred later) so a report can always
    # honestly disclose whether it describes the real manuscript or a
    # canned fixture, even after the fact.
    llm_mode: Mapped[LLMMode] = mapped_column(
        Enum(LLMMode, native_enum=False), server_default=LLMMode.unknown
    )
    # Per-stage progress + failure taxonomy state, rendered by screens 4f–4g;
    # stage granularity is what makes quota-exhausted runs resumable (D-001).
    stage_status: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # V-071 AC12: cancellation is cooperative at stage persistence
    # boundaries. The request timestamp is separate from terminal `status`
    # so a concurrent API request cannot be overwritten by the worker's
    # next stage transition before the worker sees it.
    cancel_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # BUG-144: the claim that stops `advance_once` (route-kicked) and
    # `worker_loop` (5s poll) from both entering `run_check_run` for the
    # SAME run at once -- NULL means unclaimed. Set atomically (a
    # conditional UPDATE, `app/pipeline/worker.py`'s own compare-and-swap
    # pattern, the same technique `_transition_after_boundary` already uses
    # for stage transitions) before either driver starts work, cleared in a
    # `finally` after `run_check_run` returns. A claim older than
    # `settings.pipeline_claim_stale_seconds` is treated as abandoned (the
    # process holding it crashed) and can be re-claimed -- otherwise a
    # single crash mid-run would strand that check_run unclaimed forever.
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # V-101: when the instructor last replaced this check's copy of the
    # Student Outcome tags (NULL: the copy is the one made at the start).
    outcome_tags_refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    results: Mapped[list["CheckResult"]] = relationship(back_populates="check_run")
    report: Mapped["ReadinessReport | None"] = relationship(back_populates="check_run")


class CheckRunRubric(Base, PkCreatedMixin):
    """One rubric a check applies (V-099, D-040), in the order the instructor
    chose. `CheckRun.rubric_id` stays as the primary rubric (position 0) so
    code that needs one rubric (the citation recency setting, the version
    comparison) keeps a single answer. A run saved before this table existed
    has its one row from the 0051 backfill."""

    __tablename__ = "check_run_rubric"
    __table_args__ = (
        UniqueConstraint("check_run_id", "rubric_id", name="uq_check_run_rubric_check_run_id"),
        UniqueConstraint("check_run_id", "position", name="uq_check_run_rubric_position"),
    )

    check_run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_run.id", ondelete="CASCADE"), index=True
    )
    rubric_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("rubric.id"), index=True)
    position: Mapped[int]
    # The pass mark in force for this rubric when the check was started (the
    # rubric's own, or the configured default then). Reports read it from
    # here, so changing the default later never rewrites an old report.
    pass_mark: Mapped[Decimal] = mapped_column(Numeric(5, 2))
    # The rubric's role in this check, fixed when the check starts: it either
    # counts toward the readiness band or is reported only (its section,
    # points and pass mark are shown, and it never moves the band). Reports
    # read the role from here, never from the rubric's kind as it is today.
    counts_toward_readiness: Mapped[bool] = mapped_column(Boolean)


class CheckResult(Base, PkCreatedMixin):
    __tablename__ = "check_result"

    __table_args__ = (
        CheckConstraint("judgment_revision >= 0", name="judgment_revision_nonnegative"),
    )

    check_run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_run.id", ondelete="CASCADE"), index=True
    )
    # NULL for integrity checks (F4–F7) — they aren't rubric criteria.
    criterion_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("criterion.id"), index=True
    )
    kind: Mapped[CheckKind] = mapped_column(Enum(CheckKind, native_enum=False))
    outcome: Mapped[ResultOutcome] = mapped_column(Enum(ResultOutcome, native_enum=False))
    score: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    detail: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    # NULL has no versioned instructor judgment; zero is a legacy baseline,
    # never an inferred number of historical edits.
    judgment_revision: Mapped[int | None] = mapped_column(BigInteger)

    check_run: Mapped["CheckRun"] = relationship(back_populates="results")
    flags: Mapped[list["Flag"]] = relationship(back_populates="check_result")


class Flag(Base, PkCreatedMixin):
    """A possible inconsistency, never an accusation (charter rule 3).

    evidence_excerpt and page_anchor are NOT NULL by design: a flag the
    instructor can't verify in 10 seconds is a bad flag even when correct
    (charter judgment rule 1).
    """

    __tablename__ = "flag"

    check_result_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_result.id", ondelete="CASCADE"), index=True
    )
    severity: Mapped[FlagSeverity] = mapped_column(Enum(FlagSeverity, native_enum=False))
    # Agreement score from self-consistency voting (D-006); NULL for
    # deterministic checks where confidence isn't a meaningful concept.
    confidence: Mapped[Decimal | None] = mapped_column(Numeric(4, 3))
    evidence_excerpt: Mapped[str] = mapped_column(Text)
    # Where to look: page/section locator; DOCX has no pages, so free-form.
    page_anchor: Mapped[str] = mapped_column(Text)
    # Structured per-FLAG detail (kind/reason/arithmetic) — added V-033.
    # A semantic-grading check_result has exactly one flag, so its "reason"
    # could live on check_result.detail (V-020's original design); F5/F6
    # (V-027-033) put MANY flags under ONE check_result, each with its own
    # distinct honest-wording reason, which check_result.detail's single
    # top-level key can't hold. `app.flags.service._to_flag_out` prefers
    # this field and falls back to check_result.detail for older checks.
    detail: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    annotation: Mapped[str | None] = mapped_column(Text)
    overridden: Mapped[bool] = mapped_column(Boolean, server_default="false")
    override_reason: Mapped[str | None] = mapped_column(Text)
    # BUG-078: distinguishes "confirmed the citation source is legitimate"
    # (also marks the shared citation_cache row, FEATURES.md §9) from an
    # ordinary override -- both set overridden/override_reason the same
    # way (same score-recalculation path), and override_reason is
    # instructor-authored free text on BOTH paths, so text-matching it
    # can't tell them apart reliably. A real column, not an inference
    # (design review spec, 2026-08-24).
    confirmed_citation_source: Mapped[bool] = mapped_column(Boolean, server_default="false")
    # BUG-518: the instructor agrees the finding is a real issue. Unlike the
    # citation-source confirmation above (which clears a finding), this keeps
    # it counting for readiness; it is reviewed rather than open.
    finding_confirmed: Mapped[bool] = mapped_column(Boolean, server_default="false")
    finding_confirm_note: Mapped[str | None] = mapped_column(Text)
    finding_confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    check_result: Mapped["CheckResult"] = relationship(back_populates="flags")


class FlagStatCorrection(Base, PkCreatedMixin):
    """One correction of the values a statistics finding was read with, and
    the result of rechecking them (V-105).

    Append-only: a later correction is a new row, so the history of what the
    instructor entered and what each recheck found is never rewritten (a
    database trigger refuses updates). The finding's own reading stays in
    `flag.detail`, untouched; `original_values` repeats it here so each row
    can be read on its own.
    """

    __tablename__ = "flag_stat_correction"

    flag_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("flag.id", ondelete="CASCADE"), index=True
    )
    instructor_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("instructor.id"), index=True)
    # The full corrected value set, not only the values that changed.
    values: Mapped[dict[str, Any]] = mapped_column(JSONB)
    original_values: Mapped[dict[str, Any]] = mapped_column(JSONB)
    # The recheck outcome: state, the wording shown, and its arithmetic.
    result: Mapped[dict[str, Any]] = mapped_column(JSONB)
    note: Mapped[str | None] = mapped_column(Text)


class ReadinessReport(Base, PkCreatedMixin):
    __tablename__ = "readiness_report"

    __table_args__ = (
        CheckConstraint("assessment_revision >= 0", name="assessment_revision_nonnegative"),
    )

    check_run_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("check_run.id", ondelete="CASCADE"), unique=True
    )
    # Existing records begin at zero; this is not a historical edit count.
    assessment_revision: Mapped[int] = mapped_column(BigInteger, server_default="0")
    # NULL means "no real number exists" (V-019 edge case: an all-escalated
    # run, or a rubric whose decidable weight sum is zero) — never a
    # fabricated 0 or 100 (charter rule 9).
    composite_score: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    status: Mapped[ReadinessStatus] = mapped_column(Enum(ReadinessStatus, native_enum=False))
    # The human decision (F8.5) — VERIDICAL itself never sets this.
    decision: Mapped[ReportDecision | None] = mapped_column(Enum(ReportDecision, native_enum=False))
    # V-038: when/who/optional-note for the decision above. Cleared back to
    # NULL on reopen (the reopen event itself, with its required reason, is
    # what the immutable audit log preserves — this trio is a display
    # convenience for the CURRENT decision only, not the historical record).
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_by_instructor_id: Mapped[int | None] = mapped_column(
        BigInteger, ForeignKey("instructor.id")
    )
    decision_note: Mapped[str | None] = mapped_column(Text)
    # Names of the panel members whose sheets were not submitted when the
    # chair recorded the result. Kept as written then: the panel can change
    # afterwards, the record of what it rested on cannot. NULL on decisions
    # recorded before the panel did this, and cleared with the decision.
    decision_missing_sheets: Mapped[list[str] | None] = mapped_column(JSONB(none_as_null=True))
    # The panel's points per rubric, fixed when the chair recorded the result
    # (see app/panel/basis.py). While a result stands the report, the share
    # link, the PDF and the Overview read this and not the live panel. NULL
    # while no result is recorded, and on decisions made before panels.
    decision_panel_snapshot: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))

    check_run: Mapped["CheckRun"] = relationship(back_populates="report")
