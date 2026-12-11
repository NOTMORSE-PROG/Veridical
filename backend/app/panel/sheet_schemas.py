"""Request and response shapes for panel assignment, score sheets, the
instructor's comparison and the panelist's read-only review (V-103).

Points are numbers on each rubric's own printed scale (D-038). Nothing here
carries the readiness band, which stays the report's own."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.config import get_settings
from app.db import DbInt, DbText
from app.report.rule_facts import RuleFacts
from app.report.schemas import (
    DecisionNoteRulesOut,
    EvidenceItem,
    IntegrityModuleOut,
    OriginalityScopeOut,
    PublicCoverageOut,
    ResultRecordOut,
    RubricLevelOut,
)
from app.report.statistical_scope import StatisticalCheckScopeOut
from app.report.subject_identity import ReportSubjectOut
from app.share.schemas import PublicFindingDetailOut

_settings = get_settings()
# Bounds read once at import so an oversized request is refused before the
# service runs; the service checks the current settings again.
_MAX_PANELISTS = _settings.panel_max_panelists_per_group
_REASON_MAX_CHARS = _settings.panel_override_reason_max_chars

SheetStatus = Literal["draft", "submitted", "reopened"]
# "not_started" = the panelist has not opened the sheet yet, so none exists.
# "not_submitted" = a sheet the reader is not shown (the chair sees other
# panelists' submitted sheets only, never a draft).
SheetState = Literal["not_started", "draft", "submitted", "reopened", "not_submitted"]
ProposalConfidence = Literal["decided", "unsure"]
# How the report's rubric points are stood behind: the panel's submitted
# sheets, or "waiting" while none is in. "recorded" and "automatic" are the
# older readings and still appear on a section with no panel data.
RatingBasisName = Literal["recorded", "automatic", "panel", "waiting"]
# A rubric's pass mark against the panel's mean points.
PanelPassState = Literal["met", "below", "waiting"]


class PanelChairOut(BaseModel):
    """The panelist who records a group's result. `is_you` is true when the
    person reading is that chair."""

    panelist_id: int
    display_name: str
    is_you: bool = False
    # Set when the chair's account is switched off: no one can record the
    # result until the instructor names another chair or reactivates them.
    deactivated: bool = False


# ---- assignment (instructor) -------------------------------------------------


class PanelMemberOut(BaseModel):
    panelist_id: int
    display_name: str
    email: str
    # Set = switched off: still listed, but reaches no check until reactivated.
    deactivated_at: datetime | None
    assigned_at: datetime
    # The group's chair, who records the final result. At most one per group.
    is_chair: bool = False


class GroupPanelOut(BaseModel):
    group_id: int
    group_name: str
    panelists: list[PanelMemberOut]
    # Null when no chair is named; the group then cannot record a result.
    chair_id: int | None = None


class GroupChairIn(BaseModel):
    # The panelist to name chair; null leaves the group without a chair.
    panelist_id: DbInt | None = None


class GroupPanelIn(BaseModel):
    # The whole panel; panelists left out are removed from it.
    panelist_ids: list[DbInt] = Field(default_factory=list, max_length=_MAX_PANELISTS)


class OverviewSheetOut(BaseModel):
    panelist_id: int
    state: SheetState


class OverviewCheckOut(BaseModel):
    check_run_id: int
    finished_at: datetime | None
    sheets: list[OverviewSheetOut]
    # The chair's recorded result for this check, or null while none is.
    result: ResultRecordOut | None = None


class OverviewPanelistOut(BaseModel):
    panelist_id: int
    display_name: str
    deactivated_at: datetime | None
    is_chair: bool = False


class OverviewGroupOut(BaseModel):
    group_id: int
    group_name: str
    panelists: list[OverviewPanelistOut]
    chair_id: int | None = None
    # The group's newest finished check, or None before its first one.
    latest_check: OverviewCheckOut | None


class PaginatedPanelOverview(BaseModel):
    items: list[OverviewGroupOut]
    total: int
    page: int
    page_size: int


# ---- panelist home -----------------------------------------------------------


class HomeCheckOut(BaseModel):
    check_run_id: int
    manuscript_original_filename: str | None
    finished_at: datetime | None
    sheet_state: SheetState
    # True once the chair has recorded the group's result for this check.
    result_recorded: bool = False


class HomeGroupOut(BaseModel):
    group_id: int
    group_name: str
    group_title: str | None
    # Newest first, at most the configured number per group.
    checks: list[HomeCheckOut]
    # Finished checks of this group, including any not listed above.
    total_checks: int
    chair: PanelChairOut | None = None
    # True when the panelist reading is this group's chair.
    is_chair: bool = False


class PanelHomeOut(BaseModel):
    items: list[HomeGroupOut]
    total: int
    page: int
    page_size: int
    # Over every check this panelist can reach, not only this page.
    to_score: int
    submitted: int


# ---- score sheet (panelist) --------------------------------------------------


class SheetEntryOut(BaseModel):
    criterion_id: int
    text: str
    scope: Literal["paper", "presentation"]
    levels: list[RubricLevelOut]
    max_points: float
    # What the stored grading result proposed. All null on presentation rows
    # and on paper rows where the grading passes proposed no usable level.
    ai_level_name: str | None
    ai_points: float | None
    # "decided": the system decided this level; it is pre-filled and
    # "Accept all suggestions" covers it. "unsure": the system left the
    # criterion for a person; the level is shown for reference only, the row
    # starts empty and accepting in bulk leaves it alone. Null with no
    # proposal.
    ai_confidence: ProposalConfidence | None
    # Copied from the stored result when the sheet was made: `reasoning`,
    # `evidence` [{quote, anchor}], `level`, `ai_suggestion` when the
    # stored result had one, and `confidence: "unsure"` on an unsure one.
    ai_snapshot: dict[str, Any] | None
    level_name: str | None
    points: float | None
    override_reason: str | None
    # False for a pre-filled suggestion the panelist has not confirmed yet,
    # and for an empty row. Choosing a level, or accepting the suggestions,
    # confirms it; submit waits until every row is confirmed.
    confirmed: bool
    confirmed_at: datetime | None
    # True when the panelist's level differs from the proposal.
    overrides_suggestion: bool
    updated_at: datetime


class SheetSectionOut(BaseModel):
    rubric_id: int
    title: str
    position: int
    pass_mark: float
    max_points: float
    # Sum over the rows that have a level; `n_empty` says how many do not.
    total_points: float
    n_empty: int
    n_unconfirmed: int
    entries: list[SheetEntryOut]


class PanelSheetOut(BaseModel):
    sheet_id: int
    check_run_id: int
    status: SheetStatus
    # Where the sheet stands for everyone else: a sheet that was only opened
    # is "not_started" until something on it is saved.
    state: SheetState = "not_started"
    revision: int
    submitted_at: datetime | None
    reopened_at: datetime | None
    # False once submitted, until the instructor reopens it, and while the
    # chair's recorded result for the check stands.
    editable: bool
    chair: PanelChairOut | None = None
    is_chair: bool = False
    # True while the chair's result for this check stands; the sheet is then
    # frozen until the chair reopens it.
    result_recorded: bool = False
    n_entries: int
    # Rows with no level, and rows pre-filled with a suggestion the panelist
    # has not confirmed. Submit is possible when both are 0.
    n_empty: int
    n_unconfirmed: int
    sections: list[SheetSectionOut]


class SheetEntryIn(BaseModel):
    # None empties the row.
    level_name: DbText | None
    # Room for surrounding spaces, which are trimmed before the length check.
    override_reason: DbText | None = Field(default=None, max_length=_REASON_MAX_CHARS * 2)
    expected_revision: DbInt = Field(ge=0)


class SheetRevisionIn(BaseModel):
    expected_revision: DbInt = Field(ge=0)


# ---- comparison (instructor) -------------------------------------------------


class ComparisonPanelistOut(BaseModel):
    # Null when the panelist's account was deleted; their sheet is kept and
    # `display_name` reads "Former panel member".
    panelist_id: int | None
    display_name: str
    # False for someone no longer on the group's panel or switched off: their
    # sheet is kept and listed, and is left out of every mean.
    on_panel: bool
    sheet_id: int | None
    state: SheetState
    revision: int | None
    submitted_at: datetime | None
    is_chair: bool = False


class LevelPointsOut(BaseModel):
    level_name: str
    points: float


class AiProposalOut(LevelPointsOut):
    # "unsure" when the system left the criterion for a person and this is
    # the level its grading passes proposed, shown for reference.
    confidence: ProposalConfidence


class ComparisonEntryOut(BaseModel):
    panelist_id: int | None
    sheet_id: int
    state: SheetState
    level_name: str | None
    points: float | None
    override_reason: str | None
    confirmed: bool


class ComparisonCriterionOut(BaseModel):
    criterion_id: int
    text: str
    scope: Literal["paper", "presentation"]
    max_points: float
    ai_proposal: AiProposalOut | None
    # The level the instructor set on the report for this criterion, if any.
    instructor_level: LevelPointsOut | None
    entries: list[ComparisonEntryOut]
    # Over submitted sheets of panelists on the panel only. Null with none.
    n_submitted: int
    mean_points: float | None
    # Highest minus lowest submitted points, rounded like the mean; null
    # with fewer than two.
    spread: float | None
    disagreement: bool


class ComparisonTotalOut(BaseModel):
    panelist_id: int | None
    sheet_id: int
    state: SheetState
    total_points: float
    max_points: float
    complete: bool
    # Stated only for a submitted sheet.
    meets_pass_mark: bool | None


class ComparisonSectionOut(BaseModel):
    rubric_id: int
    title: str
    position: int
    pass_mark: float
    max_points: float
    criteria: list[ComparisonCriterionOut]
    totals: list[ComparisonTotalOut]
    panel_mean_total: float | None
    # True or False once one sheet is in (the report's rule); null while waiting.
    meets_pass_mark_by_panel_mean: bool | None
    # The report's own met / below / waiting for this rubric.
    panel_state: Literal["met", "below", "waiting"] = "waiting"


class PanelComparisonOut(BaseModel):
    check_run_id: int
    group_id: int | None
    group_name: str | None
    disagreement_spread_fraction: float
    panelists: list[ComparisonPanelistOut]
    sections: list[ComparisonSectionOut]
    chair: PanelChairOut | None = None
    # The recorded result for this check, or null while none is recorded.
    result: ResultRecordOut | None = None


# ---- panelist's read-only review ---------------------------------------------
#
# Built from the share link's projection, field by field. Until the reading
# panelist has submitted their own sheet, everything the instructor recorded
# or decided is withheld (null), so it cannot steer their grading: the
# levels, outcomes and resolution state of each row, the rubric points and
# pass-mark results, the readiness band and its reason, and whether findings
# were dismissed or confirmed. After they submit, the recorded report is
# shown as a share link shows it, except the composite score, its
# thresholds, its flag deduction and any percentage, which a panelist never
# sees (ground rule 8). Rubric points are numbers on the rubric's own scale
# (D-038) and are shown after submit.


class PanelistLevelOut(BaseModel):
    name: str
    ordinal: int
    points: float
    max_points: float


class PanelistCriterionOut(BaseModel):
    criterion_id: int
    text: str
    type: str
    weight_importance: str
    kind: str
    basis: str | None
    anchor: str | None
    reasoning: str | None
    reason: str | None
    evidence: list[EvidenceItem]
    rule_facts: RuleFacts | None = None
    rule_scope_unconfirmed: bool = False
    # Withheld (null) until this panelist's sheet is submitted.
    outcome: str | None = None
    level: PanelistLevelOut | None = None
    resolved: bool | None = None
    decision_basis: str | None = None
    support_caution: str | None = None
    support_caution_scope: bool | None = None
    support_check_incomplete: bool | None = None
    later_note: str | None = None
    agreeing_passes: int | None = None
    grading_passes: int | None = None


class PanelistSectionOut(BaseModel):
    title: str
    kind: Literal["general", "student_outcome"]
    position: int
    counts_toward_readiness: bool
    max_points: float | None
    pass_mark: float
    n_levelled: int
    pending_presentation_points: float
    n_presentation_criteria: int
    is_current: bool
    needs_review: bool
    # Withheld (null) until this panelist's sheet is submitted.
    achieved_points: float | None = None
    # The system's own reading, labelled as a suggestion.
    suggested_points: float | None = None
    suggestion_label: str | None = None
    rating_basis: RatingBasisName | None = None
    rating_basis_label: str | None = None
    # The panel's mean on this rubric, the sheets it comes from and how it
    # stands against the pass mark. Aggregates only; withheld until this
    # panelist submits, so other panelists' scores cannot steer their own.
    panel_points: float | None = None
    panel_max_points: float | None = None
    panel_sheets: int | None = None
    panel_assigned: int | None = None
    panel_state: PanelPassState | None = None
    meets_pass_mark: bool | None = None
    n_decided: int | None = None
    criteria: list[PanelistCriterionOut]


class PanelistLevelledPointsOut(BaseModel):
    """The primary rubric's points, without the rating percentage."""

    achieved_points: float
    max_points: float
    n_decided: int
    n_levelled: int


class PanelistReportViewOut(BaseModel):
    check_run_id: int
    # The assessment as it stands; actions on findings send it back.
    assessment_revision: int | None = None
    subject: ReportSubjectOut
    integrity_modules: list[IntegrityModuleOut]
    manuscript_group_label: str
    manuscript_original_filename: str | None
    rubric_title: str
    llm_mode: str
    rubric_is_current: bool
    rubric_needs_review: bool
    rubric_parse_issues: list[str] | None
    readiness_basis: str | None
    originality_scope: OriginalityScopeOut | None
    statistical_check_scope: StatisticalCheckScopeOut
    assessment_incomplete: bool
    integrity_coverage: list[PublicCoverageOut]
    historical_citation_title_unverified: bool
    historical_native_math_unverified: bool
    semantic_support_unverified: bool
    results: list[PanelistCriterionOut]
    rubric_sections: list[PanelistSectionOut]
    # Withheld (null) until this panelist's sheet is submitted. `status` and
    # `reason` are the system's reading of the check, a suggestion; the result
    # is the chair's. `result` is the chair's recorded result.
    status: str | None = None
    reason: str | None = None
    unresolved_high_flag_count: int | None = None
    levelled_rating: PanelistLevelledPointsOut | None = None
    result: ResultRecordOut | None = None
    panel_assigned: int | None = None
    panel_submitted: int | None = None
    system_reading_note: str | None = None


class FindingArithmeticOut(BaseModel):
    """The numbers a finding rests on, as the instructor's detail shows them:
    what the manuscript reported, what the check recalculated, and the values
    it used."""

    reported: str | None = None
    recalculated: str | None = None
    values: list[dict[str, str | float | int]] = Field(default_factory=list)


class PanelistFindingNoteOut(BaseModel):
    """One panelist's note on a finding. Every note stays; a later one never
    replaces an earlier one. Shared with the whole panel and the instructor."""

    author_name: str
    # What the author was doing: "annotated" for a plain note, otherwise the
    # confirm, dismiss, restore or correction the words came with.
    action: str = "annotated"
    # True when the reader wrote it; None when the author or reader is unknown.
    is_you: bool | None = None
    at: datetime
    text: str


class PanelistFlagOut(BaseModel):
    id: int
    # The finding's number in the check: the same one the instructor sees.
    ordinal: int = 0
    # What it is called, which check it comes from, where it sits and what
    # to check, from the same wording the instructor's detail uses.
    title: str | None = None
    check_family: str | None = None
    what_to_check: str | None = None
    location: str | None = None
    arithmetic: FindingArithmeticOut | None = None
    check_kind: str
    severity: str
    criterion_text: str | None
    evidence_excerpt: str
    page_anchor: str
    is_passage_level: bool
    first_upload_context: bool
    problem_kind: str | None
    cited_text: str | None
    cited_authors: list[str] | None
    cited_year: str | None
    citation_metadata_review_warning: Literal["quoted_title_projection_unverified"] | None
    matched_ref: int | None
    matched_refs: list[int]
    # The finding's one shared state (D-043): the panel acts on it together
    # and every panelist, and the instructor, sees the same thing, with who
    # last acted. Shown from the start, unlike the levels and grades above.
    overridden: bool = False
    finding_confirmed: bool = False
    confirmed_citation_source: bool = False
    # The last action on the finding: "dismissed", "confirmed",
    # "source_confirmed", "reopened", "values_corrected" or "annotated", who
    # took it and when. The words behind it (`state_note`, `annotation`) are
    # shown only when a panel member wrote them; an earlier instructor's
    # remain on record but are not shown here.
    last_action: str | None = None
    last_actor_name: str | None = None
    last_actor_role: Literal["panelist", "instructor"] | None = None
    # True when the last action was this reader's own, so the desk can warn
    # before they overturn someone else's.
    last_actor_is_you: bool | None = None
    last_action_at: datetime | None = None
    state_note: str | None = None
    annotation: str | None = None
    annotation_by_name: str | None = None
    # Every panelist's note on the finding, oldest first, each with its
    # author. `annotation` above stays as the latest one for older readers.
    notes: list[PanelistFindingNoteOut] = Field(default_factory=list)
    # Withheld (null) until this panelist's sheet is submitted.
    affects_readiness: bool | None = None
    readiness_exclusion_reason: str | None = None


class PanelistReportOut(BaseModel):
    """The report as a panelist reads it. No comment count, no decision, no
    other panelist's data, findings at the share-link level."""

    # True while the reading panelist's own sheet is not submitted; every
    # field documented as withheld is then null.
    withheld_until_submitted: bool
    report: PanelistReportViewOut
    flags: list[PanelistFlagOut]
    finding_details: list[PublicFindingDetailOut]
    # When the chair's note is required, and why; the same rule the instructor
    # reads. The chair's desk shows it before a result is chosen.
    decision_note_rules: DecisionNoteRulesOut | None = None
    chair: PanelChairOut | None = None
    # True when the panelist reading is the group's chair.
    is_chair: bool = False
    # True while the chair's result for this check stands: findings and
    # sheets are frozen until the chair reopens it.
    result_recorded: bool = False


class FindingHistoryItemOut(BaseModel):
    """One step in a finding's history: what was done, by whom, and when."""

    action: Literal[
        "dismissed",
        "confirmed",
        "source_confirmed",
        "reopened",
        "restored",
        "values_corrected",
        "annotated",
    ]
    actor_name: str
    actor_role: Literal["panelist", "instructor"]
    at: datetime
    # The words the actor wrote. Withheld from panelists for an instructor's
    # earlier work, which stays on record.
    note: str | None = None


class FindingHistoryOut(BaseModel):
    flag_id: int
    items: list[FindingHistoryItemOut]


class PanelistFindingActionOut(BaseModel):
    """What a panelist gets back from acting on findings: the changed
    findings as the panel sees them, and the report as the panelist reads it
    (with the new assessment revision)."""

    flags: list[PanelistFlagOut]
    unchanged_ids: list[int] = Field(default_factory=list)
    batch_id: str | None = None
    report: PanelistReportOut
