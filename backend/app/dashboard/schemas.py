"""Dashboard KPI contract (screen 4e)."""

from datetime import date
from enum import StrEnum

from pydantic import BaseModel

from app.library.schemas import LibraryRecordRefOut


class WeeklyFinishedChecks(BaseModel):
    # The Monday the week starts on, in the configured calendar.
    week_start: date
    finished_checks: int


class PanelProgress(BaseModel):
    """Where each manuscript's latest finished check stands with its panel
    (D-043). The three counts add up to `manuscripts_checked`: the result is
    recorded, the group has a panel and a chair and the result is still to be
    recorded, or the group has no panel or no chair yet. A count of checks,
    not a judgment."""

    with_panel: int = 0
    result_recorded: int = 0
    no_panel_or_chair: int = 0
    # `no_panel_or_chair` split the way the Panel page shows it: a group with
    # people on its panel but nobody named chair yet, and a group with no
    # active panelist at all. The two add up to `no_panel_or_chair`.
    panel_without_chair: int = 0
    no_panel: int = 0


class DashboardStats(BaseModel):
    manuscripts_checked: int
    ready_count: int
    conditionally_ready_count: int
    not_ready_count: int
    needs_review_count: int
    escalations_awaiting_review: int
    # None when nothing has been graded yet — never a fabricated 0%
    # (charter rule 9).
    escalation_rate: float | None
    escalation_budget: float
    system_underperforming: bool
    # V-038 / UX review finding: how many of the (latest-done-run)
    # manuscripts above have a real recorded decision -- without this the
    # dashboard gave no signal at all that the terminal decision gate
    # (F8.5) had ever been used. Scoped to the exact same latest-done-run
    # set as every other count on this screen (BUG-012's own rule).
    decided_count: int
    # Current visible Complete queue; historical decided_count stays independent.
    complete_queue_count: int
    # BUG-211: the exact same predicate `list_manuscripts(status=checked,
    # needs_review=False)` uses (latest run done, zero unresolved
    # escalations, no decision yet) -- NOT derivable from the band counts
    # above. A manuscript's readiness BAND (`needs_review_count` above) and
    # whether it has unresolved escalations right now are different facts;
    # the frontend used to subtract the former from `manuscripts_checked`
    # as a stand-in for the latter, and the two silently diverged.
    ready_to_decide_count: int
    # BUG-212: the exact same predicates `list_manuscripts` uses for
    # `status=needs_attention` and `status=checking` -- scoped to ALL of
    # the instructor's manuscripts, not just ones with a done latest run,
    # since both predicates explicitly include manuscripts that don't have
    # one yet. Without these the "Needs you"/"In progress" tab badges had
    # no real count to fall back on whenever that tab wasn't selected.
    needs_attention_count: int
    checking_count: int
    not_checked_count: int
    # The program every count above was narrowed to, as sent; None for all.
    program: str | None = None
    # D-043: panel progress over the same latest finished checks. The counts
    # above that mean "needs the instructor's judgment" stay as they were (the
    # Review Desk's lists use the same rules); this is what the instructor
    # now follows instead.
    panel_progress: PanelProgress = PanelProgress()
    # Finished checks per week, oldest first, for the Overview's activity
    # line. A count of checks, not a judgment, so it is a plain number.
    weekly_finished_checks: list[WeeklyFinishedChecks] = []


class RubricPassCounts(BaseModel):
    """One rubric across the latest finished check of each manuscript that
    applied it (D-038). A pass mark is stated met or not met from the mean of
    the panel's submitted score sheets (D-043); a check with no submitted
    sheet is waiting for the panel, never counted as met."""

    rubric_family_id: str
    title: str
    kind: str
    # The rubric's pass mark today (its own, or the configured default).
    # Each check is judged against the pass mark recorded when it started.
    pass_mark: float
    checks: int
    met: int
    not_met: int
    # Checks with no submitted panel sheet yet. `waiting_for_panel` says the
    # same thing in the Overview's words and carries the same number.
    not_stated: int
    waiting_for_panel: int = 0
    # Checks whose copy of this rubric has no points scale, so there are no
    # points to compare with a pass mark. Counted apart from not_stated.
    no_points_scale: int


class RubricPassOverview(BaseModel):
    # The program the counts were narrowed to, as sent; None for all.
    program: str | None = None
    rubrics: list[RubricPassCounts]


class OriginalityBand(StrEnum):
    """How much of a manuscript matches Library records, as a band: the
    higher of its matched-passage count (cut-offs are settings, carried beside
    each band) and the floor its strongest finding sets (a data file).

    `not_compared` is not a step on that scale. It marks a manuscript whose
    check had nothing to compare against and found nothing, so it can never
    be read as "compared, no matches"."""

    none = "none"
    low = "low"
    medium = "medium"
    high = "high"
    not_compared = "not_compared"


class OriginalitySort(StrEnum):
    most_matched = "most_matched"
    fewest_matched = "fewest_matched"
    most_open = "most_open"
    group_asc = "group_asc"
    newest = "newest"


class ReasonCount(BaseModel):
    reason: str
    label: str
    count: int


class ReasonCounts(BaseModel):
    total: int
    reasons: list[ReasonCount]


class ReuseFindingCounts(BaseModel):
    total: int
    open: int
    confirmed: int
    # Dismissed by the instructor. Never counted as open.
    set_aside: int


class ReuseLevelRef(BaseModel):
    level: str
    label: str


class ReuseLevelCounts(ReuseLevelRef, ReuseFindingCounts):
    pass


class OriginalityLibraryScope(BaseModel):
    # Active Library records right now, which can differ from what an earlier
    # check was compared against.
    records_now: int
    # Smallest and largest number of records a counted check was compared
    # against, as saved when each check ran. None when no comparison ran.
    compared_against_min: int | None
    compared_against_max: int | None


class OriginalitySummary(BaseModel):
    # Manuscripts whose latest completed check has an originality result.
    manuscripts_checked: int
    # Of those, compared against at least one Library record.
    compared: int
    # Compared, but some of the text or some records were left out.
    partly_compared: ReasonCounts
    # Not compared at all: an empty Library, or no text that could be used.
    # Zero findings here is not evidence of originality.
    nothing_to_compare: ReasonCounts
    manuscripts_with_open_findings: int
    findings: ReuseFindingCounts
    findings_by_level: list[ReuseLevelCounts]
    library: OriginalityLibraryScope


class OriginalityBandCount(BaseModel):
    band: OriginalityBand
    label: str
    # Matched passages that put a manuscript in this band on their own; no
    # upper bound on High. A finding of a strong enough kind can also lift a
    # manuscript into Medium or High with fewer passages. Both are None for
    # "not compared", which is not decided by a count.
    min_passages: int | None
    max_passages: int | None
    manuscripts: int


class OriginalityProgramCount(BaseModel):
    # None for manuscripts whose group has no program set.
    program: str | None
    manuscripts_checked: int
    manuscripts_with_open_findings: int


class MatchedRecordCount(BaseModel):
    record: LibraryRecordRefOut
    # Findings that name this record and were not set aside.
    findings: int


class TopMatchedRecord(MatchedRecordCount):
    # How many of the instructor's manuscripts have such a finding.
    manuscripts: int


class OriginalityManuscriptRow(BaseModel):
    manuscript_id: int
    check_run_id: int
    group_label: str
    title: str | None
    original_filename: str | None
    program: str | None
    band: OriginalityBand
    band_label: str
    # Passage-level findings that were not set aside.
    matched_passage_count: int
    open_reuse_findings: int
    confirmed_reuse_findings: int
    set_aside_reuse_findings: int
    # Strongest kind of finding not set aside; None when there is none.
    highest_level: ReuseLevelRef | None
    top_matched_records: list[MatchedRecordCount]


class PaginatedOriginalityManuscripts(BaseModel):
    items: list[OriginalityManuscriptRow]
    total: int
    page: int
    page_size: int


class OriginalityOverview(BaseModel):
    summary: OriginalitySummary
    # The instructor's check uploads left out of every figure above, by why.
    not_included: ReasonCounts
    distribution: list[OriginalityBandCount]
    by_program: list[OriginalityProgramCount]
    top_matched_records: list[TopMatchedRecord]
    manuscripts: PaginatedOriginalityManuscripts
