"""Request and response shapes for panel assignment, score sheets, the
instructor's comparison and the panelist's read-only review (V-103).

Points are numbers on each rubric's own printed scale (D-038). Nothing here
carries the readiness band, which stays the report's own."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.config import get_settings
from app.db import DbInt, DbText
from app.report.schemas import FlagSummaryOut, PublicReportOut, RubricLevelOut
from app.share.schemas import PublicFindingDetailOut

_settings = get_settings()
# Bounds read once at import so an oversized request is refused before the
# service runs; the service checks the current settings again.
_MAX_PANELISTS = _settings.panel_max_panelists_per_group
_REASON_MAX_CHARS = _settings.panel_override_reason_max_chars

SheetStatus = Literal["draft", "submitted", "reopened"]
# "not_started" = the panelist has not opened the sheet yet, so none exists.
SheetState = Literal["not_started", "draft", "submitted", "reopened"]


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
    # and on paper rows the system left undecided.
    ai_level_name: str | None
    ai_points: float | None
    # Copied from the stored result when the sheet was made: `reasoning`,
    # `evidence` [{quote, anchor}], `level`, and `ai_suggestion` when the
    # stored result had one.
    ai_snapshot: dict[str, Any] | None
    level_name: str | None
    points: float | None
    override_reason: str | None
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
    n_empty: int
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
    panelist_id: int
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


class ComparisonEntryOut(BaseModel):
    panelist_id: int
    sheet_id: int
    state: SheetStatus
    level_name: str | None
    points: float | None
    override_reason: str | None


class ComparisonCriterionOut(BaseModel):
    criterion_id: int
    text: str
    scope: Literal["paper", "presentation"]
    max_points: float
    ai_proposal: LevelPointsOut | None
    # The level the instructor set on the report for this criterion, if any.
    instructor_level: LevelPointsOut | None
    entries: list[ComparisonEntryOut]
    # Over submitted sheets of panelists on the panel only. Null with none.
    n_submitted: int
    mean_points: float | None
    # Highest minus lowest submitted points; null with fewer than two.
    spread: float | None
    disagreement: bool


class ComparisonTotalOut(BaseModel):
    panelist_id: int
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


class PanelistReportOut(BaseModel):
    """The report as a panelist reads it: the share link's projection with
    the instructor's decision removed, plus findings at the share-link
    level. No comment count, no other panelist's data."""

    report: PublicReportOut
    flags: list[FlagSummaryOut]
    finding_details: list[PublicFindingDetailOut]
