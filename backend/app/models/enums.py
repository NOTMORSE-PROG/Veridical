"""Schema-level enumerations (state machines and closed value sets).

These are structural invariants owned by the code — the *thresholds* that
act on them are config (ENGINEERING.md §8), but the set of states itself
is part of the schema. Values are stored as plain VARCHAR (non-native
enums, no CHECK) so adding a member never needs a Postgres enum-type
migration; membership is validated app-side by SQLAlchemy on every write.
"""

from enum import StrEnum


class AccountRole(StrEnum):
    """Who an account is (F9). An instructor runs checks and owns the
    panelists they invite; a panelist only reaches the panel screens."""

    instructor = "instructor"
    panelist = "panelist"


class PanelSheetStatus(StrEnum):
    """A panelist's score sheet for one check (V-103). Only the panelist
    submits it; only the instructor reopens it."""

    draft = "draft"
    submitted = "submitted"
    reopened = "reopened"


class CriterionType(StrEnum):
    """F3.1 criterion router: deterministic rule vs AI grading vs (BUG-092)
    not checkable from the document at all."""

    structural = "structural"
    semantic = "semantic"
    # BUG-092: a real rubric line that describes a defense-day behavior or
    # a physical requirement (e.g. "brings three bound copies," "answers
    # questions on their feet") -- no amount of reading the manuscript can
    # settle this. Routed straight to a terminal `not_applicable` result
    # (router.py), never AI-graded, never escalated as if it were a
    # document question.
    not_assessable = "not_assessable"


class RubricKind(StrEnum):
    """What a rubric grades (V-099, D-040): the manuscript in general, or a
    set of student outcomes. Data the instructor sets, never inferred."""

    general = "general"
    student_outcome = "student_outcome"


class CriterionScope(StrEnum):
    """Whether a criterion is about the written paper or the oral
    presentation (V-099). The system reads only the paper, so a presentation
    criterion is never graded automatically."""

    paper = "paper"
    presentation = "presentation"


class IngestStatus(StrEnum):
    pending = "pending"
    processing = "processing"
    done = "done"
    failed = "failed"


class IngestFailureReason(StrEnum):
    """Closed, deliberately small taxonomy for BUG-016 (a failed-ingestion
    row must tell the instructor something honest, not nothing). Three
    buckets, not one per exception type — resist enumerating every possible
    failure; a generic-but-honest catch-all beats an ever-growing list."""

    file_too_large = "file_too_large"
    unreadable_format = "unreadable_format"
    extraction_failed = "extraction_failed"


class CheckRunStatus(StrEnum):
    """Pipeline state machine (ENGINEERING.md §4)."""

    queued = "queued"
    ingesting = "ingesting"
    structural = "structural"
    semantic = "semantic"
    integrity = "integrity"
    aggregating = "aggregating"
    done = "done"
    failed = "failed"
    # V-071 AC12: an instructor-requested terminal stop. Distinct from
    # `failed`: the system did not break, and any quota already spent stays
    # visible in the audit trail rather than being described as an error.
    cancelled = "cancelled"


class CheckKind(StrEnum):
    """What produced a check_result: a rubric criterion or an integrity check."""

    structural = "structural"
    semantic = "semantic"
    internal_agreement = "internal_agreement"  # F4
    citation_integrity = "citation_integrity"  # F5
    statistical_forensics = "statistical_forensics"  # F6
    originality_reuse = "originality_reuse"  # F7


class ResultOutcome(StrEnum):
    """Findings and non-findings, kept distinct (failure taxonomy, TESTING.md §5).

    An API being down or a check not applying must never read as a result.
    """

    passed = "passed"
    failed = "failed"
    escalated = "escalated"  # low confidence → instructor decides (F3.5)
    not_applicable = "not_applicable"
    unverifiable = "unverifiable"
    api_down = "api_down"
    quota_exhausted = "quota_exhausted"


class RubricParseStatus(StrEnum):
    """F2.2: a rubric decomposition either passed the validation gate, or
    exhausted its retries and needs manual completion in the review
    screen — never a dead-end error (charter rule 1: escalate, don't
    guess)."""

    parsed = "parsed"
    needs_review = "needs_review"


class CitationParseStatus(StrEnum):
    """F1.5: a reference entry either parsed into structured fields or is
    preserved raw — never silently dropped."""

    parsed = "parsed"
    parse_failed = "parse_failed"


class FlagSeverity(StrEnum):
    high = "high"
    med = "med"
    low = "low"


class ReadinessStatus(StrEnum):
    ready = "ready"
    conditionally_ready = "conditionally_ready"
    not_ready = "not_ready"
    # F8.1/V-019 edge case: nothing was auto-decidable (all criteria
    # escalated, or the decidable weight sum is zero) — an honest state,
    # never a fabricated number (charter rule 9: N/A is not "passed").
    needs_review = "needs_review"


class ReportDecision(StrEnum):
    """The instructor's decision — always human, never VERIDICAL's (F8.5)."""

    approved = "approved"
    returned = "returned"
    rejected = "rejected"


class LLMMode(StrEnum):
    """Which LLM backend produced a check_run's AI-graded results and
    vision fixtures (BUG-049): fake-mode fixture data was indistinguishable
    from a real Gemini call anywhere a verdict was shown — no disclosure on
    the report, the exported PDF, or the public adviser link, and the mode
    wasn't even persisted, so an old report couldn't be told apart from a
    real one after the fact. `unknown` exists ONLY for check_run rows that
    predate this column (migration 0024's backfill) — new rows always get
    `fake`/`real` explicitly at creation (`pipeline.service.create_check_run`);
    nothing new ever writes `unknown`."""

    fake = "fake"
    real = "real"
    unknown = "unknown"


class ManuscriptOrigin(StrEnum):
    """V-077 (D-028): why a `manuscript` row exists. A check upload is the
    dashboard's input to a readiness check; a Library submission exists only
    to be stored and compared against. The two are kept apart so a Library
    submission never appears on the Dashboard/Review Desk and can never be
    checked, and a checked manuscript never silently becomes a comparison
    source."""

    check_upload = "check_upload"
    library_submission = "library_submission"


class LibraryEntrySource(StrEnum):
    """How a manuscript entered the Library. `legacy_check_upload` exists
    ONLY for rows migration 0037 carried over from the pre-D-028 automatic
    write-back; nothing new ever writes it."""

    library_submission = "library_submission"
    legacy_check_upload = "legacy_check_upload"


class LibraryEntryStatus(StrEnum):
    """Library entry lifecycle (V-077). Only `active` entries are comparison
    sources, and only `active` entries have rows in the F7 embedding tables.
    `needs_decision` is ground rule 1 applied to duplicates: a possible
    duplicate waits for the instructor, it is never auto-added or auto-skipped."""

    processing = "processing"
    needs_decision = "needs_decision"
    active = "active"
    failed = "failed"
    removed = "removed"


class LibraryRemovalReason(StrEnum):
    instructor = "instructor"
    duplicate_skipped = "duplicate_skipped"
    duplicate_cleanup = "duplicate_cleanup"
    # The underlying stored file was purged through `/archive` (V-042).
    purged = "purged"
