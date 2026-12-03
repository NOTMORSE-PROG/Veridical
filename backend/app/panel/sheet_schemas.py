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
    EvidenceItem,
    IntegrityModuleOut,
    OriginalityScopeOut,
    PublicCoverageOut,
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
SheetState = Literal["not_started", "draft", "submitted", "reopened"]
ProposalConfidence = Literal["decided", "unsure"]


# ---- assignment (instructor) -------------------------------------------------


class PanelMemberOut(BaseModel):
    panelist_id: int
    display_name: str
    email: str
    # Set = switched off: still listed, but reaches no check until reactivated.
    deactivated_at: datetime | None
    assigned_at: datetime


class GroupPanelOut(BaseModel):
    group_id: int
    group_name: str
    panelists: list[PanelMemberOut]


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


class OverviewPanelistOut(BaseModel):
    panelist_id: int
    display_name: str
    deactivated_at: datetime | None


class OverviewGroupOut(BaseModel):
    group_id: int
    group_name: str
    panelists: list[OverviewPanelistOut]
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


class HomeGroupOut(BaseModel):
    group_id: int
    group_name: str
    group_title: str | None
    # Newest first, at most the configured number per group.
    checks: list[HomeCheckOut]
    # Finished checks of this group, including any not listed above.
    total_checks: int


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
    revision: int
    submitted_at: datetime | None
    reopened_at: datetime | None
    # False once submitted, until the instructor reopens it.
    editable: bool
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
    state: SheetStatus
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
    state: SheetStatus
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
    # Null unless everyone on the panel has submitted.
    meets_pass_mark_by_panel_mean: bool | None


class PanelComparisonOut(BaseModel):
    check_run_id: int
    group_id: int | None
    group_name: str | None
    disagreement_spread_fraction: float
    panelists: list[ComparisonPanelistOut]
    sections: list[ComparisonSectionOut]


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
    rating_basis: Literal["recorded", "automatic"] | None = None
    rating_basis_label: str | None = None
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
    # Withheld (null) until this panelist's sheet is submitted.
    status: str | None = None
    reason: str | None = None
    unresolved_high_flag_count: int | None = None
    levelled_rating: PanelistLevelledPointsOut | None = None


class PanelistFlagOut(BaseModel):
    id: int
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
    # Withheld (null) until this panelist's sheet is submitted: whether the
    # instructor dismissed or confirmed the finding.
    overridden: bool | None = None
    finding_confirmed: bool | None = None
    confirmed_citation_source: bool | None = None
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
