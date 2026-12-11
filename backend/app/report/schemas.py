"""Readiness report HTTP contract (F8.1-F8.2, screen 4h)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import get_settings
from app.db import DbInt, DbText
from app.ingest.schemas import FigureReading
from app.library.passage_indexing import LibraryPassageIndexingSummary
from app.report.rule_facts import RuleFacts
from app.report.source_coverage import CriterionSourceCoverageOut
from app.report.statistical_scope import StatisticalCheckScopeOut
from app.report.subject_identity import ReportSubjectOut


class EvidenceItem(BaseModel):
    quote: str
    anchor: str


class CriterionLevelOut(BaseModel):
    """V-069 AC2: a decided levelled criterion's own rung — the judgment
    the instructor reads (owner-approved treatment, 2026-08-25), not a
    percentage. `points`/`max_points` ride along for the RATING
    transcription, never shown as the primary verdict on their own."""

    name: str
    ordinal: int
    points: float
    max_points: float


class RubricLevelOut(BaseModel):
    """One rung of a criterion's OWN scale, as captured at decomposition
    (or hand-edit) time -- the resolve panel's level-picker data source
    (V-069 AC4), distinct from `CriterionLevelOut` (a DECIDED result)."""

    level: int
    name: str
    descriptor: str
    points: float


class LevelledRatingOut(BaseModel):
    """V-069 AC2: the rubric's own RATING formula, transcribed — see
    `app.report.rating`'s module docstring for why this is never merged
    into the composite score."""

    achieved_points: float
    max_points: float
    rating_percent: float
    n_decided: int
    n_levelled: int


class ResolutionOut(BaseModel):
    """Present only when an instructor resolved this criterion out of the
    escalation panel (`resolve_escalation`'s own docstring: "AI said X,
    instructor resolved to Y, reason" side by side) — surfacing this was
    previously dropped between the persisted `detail` JSON and the API
    response, so a human decision rendered on screen 4h as an ordinary
    AI-graded row with the AI's original (superseded) failure text and
    no trace of the instructor's own reason (V-055 review)."""

    type: str
    reason: str
    ai_majority_verdict: str | None


class AiSuggestionOut(BaseModel):
    """V-102: the explanation of an automatic level, written after grading
    from the grade's verified quotes and the level descriptors. Instructor
    report only: it is not on the public share link or in the PDF export.
    `for_level` is the level the suggestion explains, which is the AI's own
    proposal; `proposed_only` is true when the recorded grade is a different
    level or the row is still undecided, and `label` then says so in words
    from the wording data."""

    level_rationale: str | None
    next_level_gap: str | None
    raise_actions: list[str]
    for_level: str
    label: str
    proposed_only: bool


class PanelLevelCountOut(BaseModel):
    level_name: str
    count: int


class DecisionNoteRuleOut(BaseModel):
    """Whether recording one result value needs a written note, and why."""

    note_required: bool
    # Which reading the result goes against: the panel's own pass-mark state,
    # the system's suggested band, or both.
    because: list[Literal["panel_pass_mark", "system_reading"]] = Field(default_factory=list)
    # The plain reason(s), ready to show; null when no note is required.
    reason: str | None = None


class DecisionNoteRulesOut(BaseModel):
    """When the chair's result needs a note, stated per result value before
    the chair chooses. `panel_state` is where the panel's mean stands against
    the pass mark across the rubrics."""

    min_length: int
    panel_state: Literal["met", "below", "waiting"]
    panel_reading: str | None = None
    by_decision: dict[Literal["approved", "returned", "rejected"], DecisionNoteRuleOut]


class PanelCriterionLevelsOut(BaseModel):
    """The panel's levels for one criterion: how many submitted sheets chose
    each, best first, and whether they all chose the same one. `agree` is
    null until two sheets have scored it. Counts only, never names."""

    n_scored: int
    levels: list[PanelLevelCountOut]
    agree: bool | None = None


class CriterionResultOut(BaseModel):
    """One row of screen 4h's results table. `basis`/`anchor`/`reasoning`/
    `reason`/`evidence` all come straight from `check_result.detail` — the
    shape varies by kind (structural vs semantic vs escalated), so every
    field is optional and the UI shows only what's actually present
    (never a fabricated placeholder)."""

    check_result_id: int
    judgment_revision: int | None = None
    source_coverage: CriterionSourceCoverageOut | None = None
    rule_facts: RuleFacts | None = None
    rule_scope_unconfirmed: bool = False
    criterion_id: int
    text: str
    type: str
    # BUG-051: the raw relative weight (report/scoring.py normalises it,
    # never requires a 100 total) -- kept for completeness, but NOT what
    # either renderer displays as of D-023: a raw number asserts a scale
    # it doesn't have. Display uses `weight_importance` instead.
    weight: float
    # D-023: this run's SHARE of the rubric's total weight, bucketed into
    # the same Low/Medium/High scale flag severity already uses
    # (`app/report/weight_importance.py`) -- computed once server-side so
    # both renderers (ResultsTable.tsx, export.py) render the SAME tag
    # instead of each re-deriving a number and drifting (Track D's
    # Critical 2, the exact duplication that let "999%" and a differently-
    # rounded weight ship in two places at once).
    weight_importance: str
    kind: str
    outcome: str
    score: float | None
    basis: str | None
    anchor: str | None
    reasoning: str | None
    reason: str | None
    evidence: list[EvidenceItem]
    resolution: ResolutionOut | None
    # How the panel's submitted sheets scored this criterion (D-043). Null
    # until a sheet is submitted; never published to a share link.
    panel_levels: PanelCriterionLevelsOut | None = None
    # V-069 AC2: present only for a levelled criterion's decided result —
    # the judgment the instructor reads for that row (owner-approved
    # treatment). `None` for every ordinary pass/fail criterion, unchanged.
    level: CriterionLevelOut | None = None
    # GRADING_DECISION_POLICY="decide" (owner, 2026-10-29): how an automatic
    # grade was chosen, shown with the grade until an instructor changes it.
    # Absent on instructor judgments and on rows the AI did not grade.
    decision_basis: Literal["single_verified_pass", "lower_of_two", "middle_of_three"] | None = None
    # Why the AI left a criterion ungraded, as stable codes the screen words
    # ("evidence_not_located", "evidence_already_used"); None when not recorded.
    reason_codes: list[str] | None = None
    support_caution: str | None = None
    # The evidence check could not apply to this kind of level (BUG-608), so
    # the caution is shown without "not confirmed".
    support_caution_scope: bool = False
    # The quote check gave no usable answer for this criterion, so the caution
    # says it did not finish rather than that it did not support the grade.
    support_check_incomplete: bool = False
    # Added at report time to a grade saved before the whole-paper rule
    # (BUG-611); never part of the stored result.
    later_note: str | None = None
    agreeing_passes: int | None = None
    grading_passes: int | None = None
    # What each grading pass chose, in pass order, so the instructor can see
    # what the passes that did not agree picked. A pass with no usable grade
    # is None, and a pass may have recorded "uncertain". Set on every
    # AI-decided row (as agreeing_passes is), empty once the instructor
    # sets the grade.
    votes: list[str | None] | None = None
    # Why the AI chose its level and what would raise it (V-102), written by
    # the explanation step after grading. None when there is none.
    ai_suggestion: AiSuggestionOut | None = None
    # Why `ai_suggestion` is missing: "quota" (skipped to save today's AI
    # calls) or "failed" (the explanation could not be written). None when an
    # explanation is shown or the row was never eligible for one.
    ai_suggestion_skipped_reason: Literal["quota", "failed"] | None = None


COVERAGE_REASONS = frozenset(
    {
        "ai_not_configured",
        "ai_key_rejected",
        "source_reading_order_unresolved",
        "source_reading_order_partial",
        "reference_metadata_insufficient",
        "reference_metadata_policy_unavailable",
        "reference_source_projection_unbound",
        "metadata_comparison_policy_unavailable",
        "citation_metadata_comparison_unassessed",
        "citation_recency_incomplete",
        "author_year_citation_parse_unassessed",
        "numeric_citation_style_unassessed",
        "numeric_citation_scan_limit",
        "reference_list_unavailable",
        "reference_membership_partial",
        "reference_end_unclear",
        "reference_boundary_unclear",
        "reference_search_identity_unconfirmed",
        "statement_extraction_unassessed",
        "claim_support_unavailable",
        "statement_roles_unverified",
        "image_content_unassessed",
        "statistical_notation_unassessed",
        "native_math_unassessed",
        "native_math_inventory_unavailable",
        "native_math_source_incomplete",
        "native_math_citation_incomplete",
        "native_math_comparison_incomplete",
    }
)


class ImageAssessmentLocationOut(BaseModel):
    image_index: int = Field(ge=0)
    page: int | None = Field(default=None, gt=0)
    paragraph: int | None = Field(default=None, ge=0)
    reason: str
    # Touching PDF pieces prepared as this one image (BUG-532); 1 when unmerged.
    piece_count: int = Field(default=1, ge=1)


class NativeMathAssessmentLocationOut(BaseModel):
    paragraph: int | None = Field(default=None, ge=0)
    kind: Literal["paragraph", "table_cell"]
    n_occurrences: int = Field(ge=1)


class IntegrityCheckStatusOut(BaseModel):
    """BUG-125: on-screen disclosure that an F4/F5 integrity check did not
    fully execute. BUG-073 (same day) made the underlying `CheckResult`
    honest about this (`outcome` is `unverifiable`/`api_down`/
    `quota_exhausted`, never a masked `passed`) -- nothing surfaced it on
    screen until this. A narrow, explicit projection of `CheckResult.detail`,
    never a passthrough: F7's own `detail` carries internal-only fields
    (`matched_group_label`, BUG-050/BUG-097) that must never reach an API
    response, and the same caution applies here even though F4/F5's detail
    doesn't currently hold anything that sensitive -- the projection stays
    explicit on principle, not because today's fields happen to be safe."""

    check_kind: str
    outcome: str
    n_skipped_quota: int
    n_skipped_api_down: int
    n_skipped_parse_failure: int
    coverage_reason: str | None = None
    n_metadata_skipped_insufficient: int = 0
    n_linkage_unassessed: int = 0
    n_source_pages_unassessed: int = 0
    # The 1-based pages behind that count, so an instructor can find them;
    # None where the saved check did not record them.
    source_pages_unassessed: list[int] | None = None
    # F7: pages left out of the comparison. Either the reference list's end
    # could not be found (from the list's start to the end of the document),
    # or the body could not be told apart from the list (every page with
    # text). Word files have no pages; `not_compared_from` names the start.
    pages_not_compared: list[int] | None = None
    # Where text left out because the list's end is unclear starts, as cited
    # elsewhere in the report ("p. 157", "¶212").
    not_compared_from: str | None = None
    n_claim_support_unassessed: int = 0
    reference_list_page: int | None = None
    analysis_coverage: Literal["complete", "partial", "unsupported"] | None = None
    statistical_notation_unassessed: bool | None = None
    assessment_scope: (
        Literal[
            "reference_metadata_only",
            "available_text_and_tables",
            "available_text_and_reference_metadata",
        ]
        | None
    ) = None
    n_reference_metadata_attempted: int | None = None
    n_metadata_api_down: int = 0
    n_images_unassessed: int = 0
    n_image_occurrences_omitted: int = 0
    n_equations_unassessed: int = 0
    n_recovery_figures_unassessed: int = 0
    n_recovery_tables_unassessed: int = 0
    image_coverage_items: list[ImageAssessmentLocationOut] = Field(default_factory=list)
    native_math_inventory_state: (
        Literal["complete", "not_recorded", "unavailable", "not_applicable"] | None
    ) = None
    n_native_equations_unassessed: int | None = Field(default=None, ge=0)
    n_native_equations_unlocated: int | None = Field(default=None, ge=0)
    native_math_coverage_items: list[NativeMathAssessmentLocationOut] = Field(default_factory=list)
    native_math_excluded_paragraphs: list[int] = Field(default_factory=list)
    n_source_candidates_withheld: int = Field(default=0, ge=0)


class CitationRecencySummaryOut(BaseModel):
    """V-092: the citation recency note's summary for this run, read from
    the values the check recorded (never today's format setting). Counts,
    not percentages: a source is either inside the window, outside it, or
    has no readable year, and the last group is never judged."""

    status: Literal["assessed", "unassessed", "off"]
    policy_version: str | None = None
    enabled: bool | None = None
    check_year: int | None = None
    assessment_coverage: Literal["complete", "partial", "unsupported"] | None = None
    # Why the list was not read for dates ("reference_list_not_bound",
    # "reference_membership_partial", "reference_list_unavailable",
    # "source_unavailable", "no_references", "format_setting_invalid",
    # "recency_policy_unavailable"). None when assessed or off.
    unassessed_reason: str | None = None
    # For "off": whether this format turned it off or simply never turned
    # it on (the configured default).
    enabled_source: Literal["format", "default"] | None = None
    window_years: int | None = None
    window_source: Literal["format", "default"] | None = None
    counts_toward_readiness: bool | None = None
    reference_year: int | None = None
    reference_year_basis: Literal["manuscript_year", "check_date"] | None = None
    # The title-page line the manuscript year was read from, and where.
    reference_year_evidence_text: str | None = None
    reference_year_evidence_anchor: str | None = None
    # Why the manuscript's own year was not used when the format asked for
    # it: "manuscript_year_not_found", "manuscript_year_ambiguous",
    # "manuscript_year_after_check_date",
    # "manuscript_year_precedes_cited_source".
    reference_year_fallback_reason: str | None = None
    oldest_year_in_window: int | None = None
    n_references: int = Field(default=0, ge=0)
    n_dated: int = Field(default=0, ge=0)
    n_outside_window: int = Field(default=0, ge=0)
    n_within_window: int = Field(default=0, ge=0)
    n_dated_after_reference_year: int = Field(default=0, ge=0)
    n_year_not_readable: int = Field(default=0, ge=0)
    # "no_date" (n.d., in press), "no_year", "conflicting_years", "no_text".
    year_not_readable_reasons: dict[str, int] = Field(default_factory=dict)
    # 1-based reference numbers, as an instructor counts the list.
    year_not_readable_reference_numbers: list[int] = Field(default_factory=list)
    # Why only part of the list was dated, when it was:
    # "reference_membership_partial" (entries kept as complete were dated;
    # later material such as an appendix was left out). None otherwise.
    scope_limit_reason: str | None = None


class OriginalityScopeOut(BaseModel):
    library_passage_indexing: LibraryPassageIndexingSummary | None = None
    literal_unassessed_passages: int | None = Field(default=None, ge=0)
    """V-077 (D-028): what the originality check compared against, shown on
    screen so an empty result over an empty Library can never read as
    evidence of originality. `compared_count` is the check's own recorded
    count (`archive_size_n`), None when it was not recorded. `corpus` is
    "library" for checks run since D-028 and "pre_library" for older ones,
    which counted the former automatic archive instead. A count, not a
    judgment (charter ground rule 8 applies to judgments only)."""

    compared_count: int | None
    corpus: Literal["library", "pre_library"]
    # "no_text": the checked manuscript had no readable text, so no
    # comparison ran at all (distinct from an empty Library).
    # "reference_boundary_unclear": it had text, but the body could not be
    # told apart from the reference list, so none of it was compared.
    # "reference_list_unconfirmed": an older run that left the whole body out
    # because the reference list could not be confirmed; it had text.
    not_compared_reason: (
        Literal[
            "no_text",
            "no_comparison_archive",
            "source_unresolved",
            "reference_boundary_unclear",
            "reference_list_unconfirmed",
        ]
        | None
    ) = None


class UndeterminedPairOut(BaseModel):
    intent_text: str
    intent_anchor: str
    outcome_text: str
    outcome_anchor: str
    reason: str | None = None
    comparison_method: Literal["generation", "phase_guard", "unknown"] = "unknown"


class UndeterminedPairsOut(BaseModel):
    """Selected pairs left unresolved, including those not compared with AI."""

    count: int
    compared_count: int
    locally_unassessed_count: int | None = Field(default=None, ge=0)
    pairs: list[UndeterminedPairOut]


class AgreementSetAsideOut(BaseModel):
    """A result left out of the comparison because it sits in a part of the
    paper that usually does not report the study's own results."""

    text: str
    page_anchor: str | None = None
    role: str
    # BUG-639: the chapter it sits in, as titled in the manuscript; None
    # where the run did not record it.
    chapter: str | None = None


class AgreementRoleCountOut(BaseModel):
    role: str
    count: int = Field(ge=1)


class AgreementScopeOut(BaseModel):
    """What the agreement check covered, from its saved record (BUG-617).
    Coverage only: no verdict counts, because a count of agreeing pairs
    invites more trust than the pairing supports. A missing value is None,
    never zero."""

    n_objectives: int | None = Field(default=None, ge=0)
    n_results: int | None = Field(default=None, ge=0)
    # Objectives VERIDICAL matched to at least one result; None when the run
    # did not record it.
    n_objectives_matched: int | None = Field(default=None, ge=0)
    # None when the run did not record its results-section reading.
    results_section_identified: bool | None = None
    n_results_set_aside: int | None = Field(default=None, ge=0)
    n_results_too_short: int | None = Field(default=None, ge=0)
    set_aside_by_role: list[AgreementRoleCountOut] = Field(default_factory=list)
    # The statements themselves; left out of shared (adviser) copies.
    set_aside: list[AgreementSetAsideOut] = Field(default_factory=list)
    # An objective with no matching result is never reported.
    absence_leads_withheld: bool = False
    # Pairs the check could not judge (AI unavailable, capacity, a rejected
    # key, an unreadable answer). None when the run recorded none of these.
    n_pairs_skipped: int | None = Field(default=None, ge=0)
    # BUG-639: aim-like statements found before objectives in other studies,
    # methods or appendices were set aside (`n_objectives` is those kept).
    # All None or empty on runs saved before the check recorded them.
    n_objectives_extracted: int | None = Field(default=None, ge=0)
    objectives_section_identified: bool | None = None
    n_objectives_set_aside: int | None = Field(default=None, ge=0)
    objectives_set_aside_by_role: list[AgreementRoleCountOut] = Field(default_factory=list)
    # The statements themselves; left out of shared (adviser) copies.
    objectives_set_aside: list[AgreementSetAsideOut] = Field(default_factory=list)
    # Every aim would have been set aside, so none was: how many the chapter
    # map would have set aside. None when that did not happen.
    n_objectives_kept_despite_role: int | None = Field(default=None, ge=0)


class IntegrityModuleOut(BaseModel):
    check_kind: Literal[
        "internal_agreement", "citation_integrity", "statistical_forensics", "originality_reuse"
    ]
    state: Literal["completed", "partial", "incomplete", "not_applicable", "not_recorded"]
    undetermined: UndeterminedPairsOut | None = None
    # internal_agreement only; None for runs saved before it was recorded.
    agreement_scope: AgreementScopeOut | None = None
    # Why the check covered less than everything, as a code from
    # COVERAGE_REASONS only (never free text); None when none was recorded.
    coverage_reason: str | None = None


class RubricSectionOut(BaseModel):
    """One applied rubric's part of the report (V-099, D-038, D-040): its own
    points, rating and pass mark, and its criterion rows. The numbers are the
    rubric's printed scale over recorded levels. They are never the readiness
    band and are not merged with it."""

    rubric_id: int
    title: str
    kind: Literal["general", "student_outcome"]
    position: int
    # False when this rubric is reported only in this check: its section is
    # complete, and it does not move the readiness band.
    counts_toward_readiness: bool = True
    # None when the rubric has no levelled paper criteria: it has no points
    # formula to transcribe, and no rating is invented for it.
    achieved_points: float | None = None
    max_points: float | None = None
    rating_percent: float | None = None
    # "recorded": a person stands behind every counted level (the instructor
    # set each one, or recorded the report's final decision). "automatic":
    # the points are a suggestion from automatic grades. None with no rating.
    # `rating_basis_label` is the wording to show beside the points.
    rating_basis: Literal["recorded", "automatic", "panel", "waiting"] | None = None
    rating_basis_label: str | None = None
    # The panel's reading of this rubric (D-043): the mean of the submitted
    # score sheets, over the points the sheet offers (paper and presentation
    # criteria alike). These are the official points; `achieved_points` above
    # is the system's own suggestion from its grading. `panel_state` compares
    # the panel's points with the pass mark and is "waiting" until one sheet
    # is in.
    panel_points: float | None = None
    panel_max_points: float | None = None
    panel_sheets: int = 0
    panel_assigned: int = 0
    panel_state: Literal["met", "below", "waiting"] = "waiting"
    # The pass mark written down when the check started.
    pass_mark: float
    # Stated only for recorded points, and only once every levelled paper
    # criterion has a level. Null for automatic points, whatever they add
    # up to, and for a partial sum.
    meets_pass_mark: bool | None = None
    # What the automatic points would give, for the instructor to see before
    # confirming. Null once the points are recorded. Never a final result.
    provisional_meets_pass_mark: bool | None = None
    # Levelled paper criteria with a level, and of those how many a person
    # stands behind (`n_confirmed`); the rest are proposed by the system.
    n_decided: int = 0
    n_confirmed: int = 0
    n_levelled: int = 0
    # Points of the presentation criteria, which people grade at the
    # defense. Not part of `max_points` or the rating above.
    pending_presentation_points: float = 0.0
    n_presentation_criteria: int = 0
    is_current: bool = True
    needs_review: bool = False
    criteria: list[CriterionResultOut] = Field(default_factory=list)


class SoContributingRubricOut(BaseModel):
    """An applied rubric with at least one criterion tagged with the outcome,
    by its place in this check (`RubricSectionOut.position`)."""

    position: int
    title: str
    # False when this rubric is reported only in this check.
    counts_toward_readiness: bool = True


class SoRollupRowOut(BaseModel):
    """One Student Outcome's share of the points (V-101, D-038, D-040): the
    levels recorded for every applied criterion tagged with it, summed on
    the rubrics' own printed scales. Like a rubric section, it is a grade
    arithmetic, never the readiness band, and it carries no pass mark. Read
    `rating_basis` before the numbers: "automatic" points are a suggestion
    nobody has confirmed yet."""

    so_set_id: int
    so_set_title: str
    # None when the outcome has since been removed from its set; the code
    # and title are the check's own copy either way.
    outcome_id: int | None
    code: str
    title: str
    # None when no tagged paper criterion has a points scale.
    achieved_points: float | None = None
    max_points: float | None = None
    # Achieved as a share of possible points; `rating_percent_label` is the
    # wording to show with it.
    rating_percent: float | None = None
    rating_percent_label: str = ""
    rating_basis: Literal["recorded", "automatic"] | None = None
    rating_basis_label: str | None = None
    # Every applied criterion tagged with this outcome, paper or presentation.
    n_criteria: int
    # Of those, how many also count toward another outcome in this roll-up.
    n_shared_criteria: int = 0
    # Levelled paper criteria with a level, and of those how many are
    # confirmed by a person; the rest are proposed by the system.
    n_decided: int = 0
    n_confirmed: int = 0
    n_levelled: int = 0
    contributing_rubrics: list[SoContributingRubricOut] = Field(default_factory=list)
    # One plain line when some of the points come from a rubric that is
    # reported only in this check.
    reported_only_note: str | None = None
    # Points of tagged presentation criteria, graded by people at the
    # defense. Not part of `max_points` or the rating above.
    pending_presentation_points: float = 0.0


class ResultRecordOut(BaseModel):
    """The result recorded for a check, and by whom (D-043). The group's panel
    chair records it; a result recorded earlier by the instructor stays
    readable with the instructor's name. `missing_sheets` names the panel
    members whose sheets were not submitted when it was recorded, as they were
    then (null for a result recorded before that was kept)."""

    decision: Literal["approved", "returned", "rejected"]
    note: str | None = None
    recorded_by_name: str | None = None
    recorded_by_role: Literal["panel_chair", "instructor"] | None = None
    recorded_at: datetime | None = None
    missing_sheets: list[str] | None = None
    # How many were missing: all a public share link carries of them.
    missing_sheet_count: int | None = None


class PanelSummarySectionOut(BaseModel):
    """One applied rubric as the panel graded it (V-103). Points are the
    rubric's own printed scale (D-038); never merged with the band."""

    position: int
    rubric_id: int | None = None
    title: str = ""
    # Mean total over submitted sheets of panelists on the panel; null with none.
    panel_mean_points: float | None
    # Points possible on the sheet: every levelled criterion, paper and
    # presentation alike.
    max_points: float
    pass_mark: float
    # Null unless every panelist on the panel has submitted.
    meets_pass_mark_by_panel_mean: bool | None


class PanelSummaryOut(BaseModel):
    assigned: int
    submitted: int
    drafts: int
    sections: list[PanelSummarySectionOut]


class ReportOut(BaseModel):
    check_run_id: int
    subject: ReportSubjectOut = Field(default_factory=ReportSubjectOut)
    integrity_modules: list[IntegrityModuleOut] = Field(default_factory=list)
    assessment_revision: int | None = None
    assessment_provenance: (
        Literal["current", "recorded_decision", "recomputed_without_recorded_breakdown"] | None
    ) = None
    figure_readings: list[FigureReading] | None = None
    # Compatibility name: missing current support-policy metadata, not an age test.
    historical_semantic_support_unverified: bool = False
    historical_citation_title_unverified: bool = False
    # Compatibility name: unrecorded coverage, including unknown applicability;
    # this does not identify the source format or measure equation presence.
    historical_native_math_unverified: bool = False
    # BUG-128: instructor-only (never added to `PublicReportOut` below,
    # which has no instructor actions by design) -- lets the frontend
    # deep-link an integrity-check remedy straight into the existing
    # Dashboard "Run again" mechanism (`RerunModal`), which already keys
    # off this id, without a second lookup.
    manuscript_id: int
    manuscript_group_label: str
    # BUG-022: group_label defaults to "Ungrouped" and can't distinguish
    # two manuscripts alone; None for rows ingested before this column
    # existed.
    manuscript_original_filename: str | None
    rubric_title: str
    status: str
    composite_score: float | None
    thresholds: dict[str, float]
    reason: str | None
    # Criterion rows a person stands behind (an instructor's grade, or any
    # grade once the decision is recorded), and rows that only carry a grade
    # the system proposed. The report says "confirmed" and "proposed" with
    # these, so its lines never count the same rows two ways.
    n_criteria_confirmed: int = 0
    n_criteria_proposed: int = 0
    # Already computed by score_check_run (scoring.py) but previously
    # dropped before reaching the API — without these the frontend could
    # only hedge ("Not Ready because the score is X% OR a flag exists")
    # instead of stating the actual determining factor (V-055 4h review).
    flag_deduction: float
    unresolved_high_flag_count: int
    # BUG-049: "fake" (fixture data, no real Gemini call), "real", or
    # "unknown" (a run that predates this field, migration 0024's
    # backfill) — shown wherever this report's verdict is shown so
    # fixture-derived flags/scores can never be mistaken for real
    # findings about the manuscript.
    llm_mode: str
    results: list[CriterionResultOut]
    # V-038 (F8.5) — the terminal gate. `decision` is None until the
    # instructor decides; once set, the report is frozen (blocked from a
    # new decision) until an explicit, reasoned reopen.
    decision: str | None = None
    decided_at: datetime | None = None
    decision_note: str | None = None
    # Gates the decide action client-side (the server re-checks
    # authoritatively regardless — this is for the UI to explain BEFORE a
    # blocked attempt, per AC1: "blocked w/ count + link to panel").
    pending_review_count: int = 0
    # Edge case: a decision made against a rubric version that is no
    # longer the active one for its family (a newer version has since been
    # confirmed) — surfaces as a warning banner, never silently hidden.
    rubric_is_current: bool = True
    # BUG-052: whether the rubric this run graded against was confirmed
    # while `parse_status` was still `needs_review` (the parser's own
    # coverage gate wasn't satisfied at decomposition time). Confirming a
    # rubric is the instructor's resolution of that ambiguity (charter
    # rule 1, human-in-the-loop) -- but the fact that a warning EXISTED
    # must survive activation, not vanish the instant Confirm is clicked,
    # so an instructor or adviser reading the report later can see the
    # measuring instrument was flagged.
    rubric_needs_review: bool = False
    rubric_parse_issues: list[str] | None = None
    # V-041 — the version-comparison line: the same manuscript's most
    # recent OTHER done+reported run, if one exists (e.g. this run is a
    # re-check against a newer rubric version). None when this is the
    # manuscript's first reported run — never a fabricated comparison.
    previous_status: str | None = None
    previous_composite_score: float | None = None
    # BUG-125: empty when every F4/F5 integrity check either fully ran or
    # never applies to this manuscript (`not_applicable`) -- never a
    # fabricated empty state, the same convention `rubric_parse_issues`
    # already follows.
    integrity_check_status: list[IntegrityCheckStatusOut] = []
    statistical_check_scope: StatisticalCheckScopeOut = Field(
        default_factory=StatisticalCheckScopeOut
    )
    # V-069 AC2/AC3: `None` whenever no criterion in this rubric is
    # levelled — a pass/fail rubric's report gains no new visible field.
    levelled_rating: LevelledRatingOut | None = None
    # V-077: None when this run has no originality result (skipped, failed,
    # or still running); CoverageStatement owns those states.
    originality_scope: OriginalityScopeOut | None = None
    # V-092: None for runs made before the recency note existed, or with no
    # citation-integrity result yet.
    citation_recency: CitationRecencySummaryOut | None = None
    # V-099: one section per rubric this check applied, in order. `results`
    # above still lists every criterion row, and `levelled_rating` and the
    # `rubric_*` fields still describe the first (primary) rubric.
    rubric_sections: list[RubricSectionOut] = Field(default_factory=list)
    # Which rubrics the readiness band is based on and which are reported
    # only, as one sentence. None for a one-rubric check.
    readiness_basis: str | None = None
    # V-104: live comments pinned to the manuscript, by every author. The
    # comments themselves come from /check-runs/{id}/comments; the public
    # share view never carries this field (PublicReportOut is an allowlist).
    comment_count: int = 0
    # V-101: points per Student Outcome over every applied rubric. Empty when
    # no applied criterion is tagged. `so_untagged_criteria` counts applied
    # criteria with no tag (they appear under no outcome); `so_rollup_note`
    # is set when a criterion counts toward more than one outcome.
    so_rollup: list[SoRollupRowOut] = Field(default_factory=list)
    so_untagged_criteria: int = 0
    so_rollup_note: str | None = None
    # When the instructor last replaced this check's copy of the tags (null:
    # the copy made when the check started), and a plain line when that was
    # after the final decision.
    so_tags_refreshed_at: datetime | None = None
    so_tags_refreshed_note: str | None = None
    # V-103: how far the panel has scored this check. None when nobody is on
    # the group's panel and no sheet exists. Instructor only: the share
    # payload and the panelist's view never carry it.
    panel_summary: PanelSummaryOut | None = None
    # When the chair's note is required, and why (D-043). Instructor only.
    decision_note_rules: DecisionNoteRulesOut | None = None
    # D-043: the result as recorded for this check, with who recorded it and
    # the sheets still missing then. `decision`, `decided_at` and
    # `decision_note` above stay as they were; this adds the person.
    result_record: ResultRecordOut | None = None
    # Whether the group's panel has a chair, for the instructor's own screen
    # and the PDF: no chair means no one can record the result yet.
    panel_chair_named: bool = False
    # The panel as it stands for this check: members on the panel now, and
    # how many of them have submitted a sheet.
    panel_assigned: int = 0
    panel_submitted: int = 0
    # The band above (`status`, `reason`) is the system's reading, offered as
    # a suggestion. This sentence says so, for the screen and the PDF.
    system_reading_note: str | None = None


class PublicSoRollupRowOut(BaseModel):
    """`SoRollupRowOut` for the public share link, with no internal ids: an
    outcome is named by its set's place in the roll-up (`set_position`, from
    0) and its code; rubrics by their place in the check."""

    set_position: int
    so_set_title: str
    code: str
    title: str
    achieved_points: float | None = None
    max_points: float | None = None
    rating_percent: float | None = None
    rating_percent_label: str = ""
    rating_basis: Literal["recorded", "automatic"] | None = None
    rating_basis_label: str | None = None
    n_criteria: int
    n_shared_criteria: int = 0
    # Levelled paper criteria with a level, and of those how many are
    # confirmed by a person; the rest are proposed by the system.
    n_decided: int = 0
    n_confirmed: int = 0
    n_levelled: int = 0
    contributing_rubrics: list[SoContributingRubricOut] = Field(default_factory=list)
    reported_only_note: str | None = None
    pending_presentation_points: float = 0.0


class PublicCriterionResultOut(BaseModel):
    """BUG-044 fix: the public, unauthenticated adviser view's (screen 4l)
    per-criterion row — an explicit, minimal projection, deliberately NOT
    `CriterionResultOut`, so a field added to the instructor-facing model
    is never auto-published to an anonymous reader. Excludes `resolution`
    specifically: it carries the instructor's own private reasoning for
    overriding an AI verdict (e.g. "I'm passing this because the student
    has had a rough term"), which `SharedReportOut`'s own prior docstring
    claimed was already excluded — it wasn't, because that version was
    typed as `ReportOut` itself and inherited every field `ReportOut` ever
    grows."""

    criterion_id: int
    # Safe disclosure only; private capability digests are never published.
    rule_scope_unconfirmed: bool = False
    text: str
    type: str
    weight: float
    weight_importance: str
    kind: str
    outcome: str
    score: float | None
    basis: str | None
    anchor: str | None
    reasoning: str | None
    reason: str | None
    evidence: list[EvidenceItem]
    # V-087: how an automatic grade was chosen and any caution about its
    # evidence. They describe the system's grading, not the instructor's
    # private reasoning, and are empty once the instructor sets the grade.
    decision_basis: Literal["single_verified_pass", "lower_of_two", "middle_of_three"] | None = None
    support_caution: str | None = None
    # The evidence check could not apply to this kind of level (BUG-608), so
    # the caution is shown without "not confirmed".
    support_caution_scope: bool = False
    # The quote check gave no usable answer for this criterion, so the caution
    # says it did not finish rather than that it did not support the grade.
    support_check_incomplete: bool = False
    # Added at report time to a grade saved before the whole-paper rule
    # (BUG-611); never part of the stored result.
    later_note: str | None = None
    agreeing_passes: int | None = None
    grading_passes: int | None = None
    # V-069 AC5: the adviser view carries the level too, same as the
    # Saved rule observations deliberately publish only their typed fields,
    # including recorded heading text, never arbitrary result detail.
    rule_facts: RuleFacts | None = None
    # V-069 AC5: the adviser view carries the level too, same as the
    # instructor-facing report — a level name is what was decided, not
    # instructor-private reasoning (unlike `resolution`, deliberately
    # still excluded here).
    level: CriterionLevelOut | None = None
    # V-069 (UX review finding, live-reproduced): `resolution` is
    # deliberately excluded above (BUG-044, the reason text is private),
    # but that left this row's PROVENANCE label with no honest signal at
    # all — `sourceCaption()`/`_source_caption()` fell through to
    # "AI-graded" for a criterion an instructor actually resolved by hand,
    # showing the AI's own superseded evidence as if it were the final
    # word. `resolved` is the non-private half of `resolution` (a bare
    # fact, not the reasoning) — safe to publish, same boundary BUG-052
    # already drew for `rubric_needs_review`.
    resolved: bool = False
    # Says whose level `level` is: the system's suggestion, or one an
    # instructor recorded before panels. Never a panel score.
    level_label: str | None = None


class PublicCoverageOut(BaseModel):
    """What one integrity check left out, for the adviser view (BUG-676):
    its recorded coverage code, the pages it could not read or did not
    compare, and counts of the items it did not check. Copied from the
    report's own coverage record, never recomputed; no reasons, links,
    excerpts or service details cross."""

    model_config = ConfigDict(extra="forbid")

    check_kind: Literal[
        "internal_agreement", "citation_integrity", "statistical_forensics", "originality_reuse"
    ]
    # COVERAGE_REASONS only (never free text); None when none was recorded.
    coverage_reason: str | None = None
    # Pages the check could not read in a reliable order, so left out. The
    # count can be known when the pages were not recorded.
    n_pages_not_read: int = Field(default=0, ge=0)
    pages_not_read: list[int] = Field(default_factory=list)
    # F7: pages left out of the comparison, and where that text starts.
    pages_not_compared: list[int] = Field(default_factory=list)
    not_compared_from: str | None = None
    # Items not checked, by kind, as the check counted them.
    n_skipped_service: int = Field(default=0, ge=0)
    n_skipped_capacity: int = Field(default=0, ge=0)
    n_skipped_unreadable: int = Field(default=0, ge=0)
    n_references_unverified: int = Field(default=0, ge=0)
    n_citation_links_unchecked: int = Field(default=0, ge=0)
    n_claims_unchecked: int = Field(default=0, ge=0)
    n_images_unchecked: int = Field(default=0, ge=0)
    n_tables_unchecked: int = Field(default=0, ge=0)
    n_equations_unchecked: int = Field(default=0, ge=0)


class PublicRubricSectionOut(BaseModel):
    """`RubricSectionOut` for the public share link: the same numbers, with
    the public criterion rows (no instructor-private reasoning). Keyed by
    `position`; the internal rubric id is not published."""

    title: str
    kind: Literal["general", "student_outcome"]
    position: int
    # False when this rubric is reported only in this check: its section is
    # complete, and it does not move the readiness band.
    counts_toward_readiness: bool = True
    # None when the rubric has no levelled paper criteria: it has no points
    # formula to transcribe, and no rating is invented for it.
    # Only points recorded by a person (an instructor's earlier record).
    # The panel's mean is `panel_points`; the system's own reading is
    # `suggested_points`, labelled as a suggestion, never as a recorded grade.
    achieved_points: float | None = None
    max_points: float | None = None
    rating_percent: float | None = None
    suggested_points: float | None = None
    suggestion_label: str | None = None
    rating_basis: Literal["recorded", "automatic", "panel", "waiting"] | None = None
    rating_basis_label: str | None = None
    panel_points: float | None = None
    panel_max_points: float | None = None
    panel_sheets: int = 0
    panel_assigned: int = 0
    panel_state: Literal["met", "below", "waiting"] = "waiting"
    pass_mark: float
    # Stated only for recorded points. The suggested result of automatic
    # points is not published at all.
    meets_pass_mark: bool | None = None
    n_decided: int = 0
    n_levelled: int = 0
    # Points of the presentation criteria, which people grade at the
    # defense. Not part of `max_points` or the rating above.
    pending_presentation_points: float = 0.0
    n_presentation_criteria: int = 0
    is_current: bool = True
    needs_review: bool = False
    criteria: list[PublicCriterionResultOut] = Field(default_factory=list)


class PublicReportOut(BaseModel):
    """BUG-044 fix: the public, unauthenticated adviser view's report
    payload — deliberately NOT `ReportOut`. Excludes `previous_status`/
    `previous_composite_score` (a DIFFERENT, never-shared check run's own
    outcome — V-041's comparison line was never meant for this audience)
    and `pending_review_count` (the frontend derives an equivalent count
    from `results` itself; the field doesn't need a public value at all).
    `decision_note` stays: V-040's own `ShareModal.tsx`/`DecisionModal.tsx`
    copy already discloses it specifically to the instructor before they
    share or write one — the one decision-adjacent field this audience
    legitimately has informed consent to see."""

    check_run_id: int
    assessment_revision: int | None = None
    subject: ReportSubjectOut = Field(default_factory=ReportSubjectOut)
    integrity_modules: list[IntegrityModuleOut] = Field(default_factory=list)
    manuscript_group_label: str
    manuscript_original_filename: str | None
    rubric_title: str
    status: str
    composite_score: float | None
    thresholds: dict[str, float]
    reason: str | None
    flag_deduction: float
    unresolved_high_flag_count: int
    # BUG-049: the public adviser view has NO other context at all --
    # this is the one audience that matters most for this disclosure.
    llm_mode: str
    results: list[PublicCriterionResultOut]
    decision: str | None = None
    decided_at: datetime | None = None
    decision_note: str | None = None
    # D-043: who recorded the result and which sheets were missing then.
    result_record: ResultRecordOut | None = None
    panel_assigned: int = 0
    panel_submitted: int = 0
    system_reading_note: str | None = None
    rubric_is_current: bool = True
    # BUG-052: the adviser needs to know the measuring instrument was
    # flagged too, not just the instructor.
    rubric_needs_review: bool = False
    rubric_parse_issues: list[str] | None = None
    levelled_rating: LevelledRatingOut | None = None
    # V-099: published like `levelled_rating`: a rubric's points and pass
    # mark are what was graded, not private reasoning.
    rubric_sections: list[PublicRubricSectionOut] = Field(default_factory=list)
    readiness_basis: str | None = None
    # V-101: published like the rubric sections, keyed by code, no ids.
    so_rollup: list[PublicSoRollupRowOut] = Field(default_factory=list)
    so_untagged_criteria: int = 0
    so_rollup_note: str | None = None
    so_tags_refreshed_note: str | None = None
    # V-077: published deliberately (unlike `integrity_check_status`): it
    # identifies no one, and without it an adviser could read "no reuse
    # found" over an empty Library as a clean result.
    originality_scope: OriginalityScopeOut | None = None
    statistical_check_scope: StatisticalCheckScopeOut = Field(
        default_factory=StatisticalCheckScopeOut
    )
    # Coverage fact only: no private rationale, raw detail, or source identity.
    assessment_incomplete: bool = False
    # BUG-676: what each integrity check left out, from the live report.
    integrity_coverage: list[PublicCoverageOut] = Field(default_factory=list)
    historical_citation_title_unverified: bool = False
    historical_native_math_unverified: bool = False
    semantic_support_unverified: bool = False


class DecisionIn(BaseModel):
    expected_revision: DbInt = Field(strict=True, ge=0)
    decision: Literal["approved", "returned", "rejected"]
    note: DbText | None = None


class ReopenIn(BaseModel):
    expected_revision: DbInt = Field(strict=True, ge=0)
    # Always required (the decision note is only conditionally required,
    # BUG-095) -- undoing a decision is exactly the kind of action this
    # project's own audit-trail philosophy (V-024) says must explain
    # itself.
    reason: DbText = Field(min_length=1)

    # BUG-105: the identical defect BUG-096 fixed for ResolveEscalationIn
    # -- min_length=1 let a single character satisfy a field whose own
    # comment says it "must explain itself." Reuses
    # resolution_reason_min_length rather than inventing a second number.
    @field_validator("reason")
    @classmethod
    def _reason_meets_the_minimum(cls, value: str) -> str:
        stripped = value.strip()
        minimum = get_settings().resolution_reason_min_length
        if len(stripped) < minimum:
            raise ValueError(f"reason must be at least {minimum} characters")
        return stripped


class EscalatedItemOut(BaseModel):
    """One row of the "needs your review" panel (V-023, rendered FIRST on
    screen 4h — never a silent score contribution)."""

    assessment_revision: int | None = Field(default=None, strict=True, ge=0)
    check_result_id: int
    criterion_id: int
    criterion_text: str
    weight: float
    agreement: float | None
    votes: list[str | None]
    ai_majority_verdict: str | None
    # BUG-170: True when `ai_majority_verdict` is a real, agreed-upon vote
    # that `outcome_and_score` still cannot match to this criterion's own
    # scale -- `resolve_escalation`'s `accept_majority` path always 409s in
    # this case, so the panel must not offer it as a live choice while still
    # honestly reporting that the passes agreed (`reason` already explains
    # why the agreed verdict doesn't count).
    verdict_unrecognized: bool = False
    support_withheld: bool = False
    support_status: str | None = None
    evidence: list[EvidenceItem] = Field(default_factory=list)
    reasoning: str | None = None
    reason: str | None
    # "low_confidence" = the AI graded it and hesitated; "not_graded" = the
    # AI never ran (quota spent / API down). The instructor must be able to
    # tell these apart (V-050) — they carry very different evidence.
    review_reason: str = "low_confidence"
    # V-068 AC1/Q2: quotes the model actually returned but that failed
    # containment verification — the charter's 10-second verification bar
    # applied to the panel that most needed it and had none before. Never
    # merged into a verified `evidence` list (no real anchor exists for an
    # unverified quote); rendered under its own "could not verify" label.
    unverified_evidence: list[str] | None = None
    # BUG-515: why the AI left this criterion ungraded, as stable codes
    # ("evidence_not_located", "evidence_already_used"); None when not recorded.
    reason_codes: list[str] | None = None
    # BUG-045: True when the batch's document text matched a pattern for
    # language addressed at a grader/system/AI — `review_reason` is already
    # "injection_suspected" in that case, but the UI needs the actual
    # matched excerpt to let the instructor verify the flag directly rather
    # than trusting a bare claim (judgment §1's 10-second verification bar).
    injection_suspected: bool = False
    injection_matched_snippet: str | None = None
    # V-069 AC4: the criterion's own scale, so the panel can render a level
    # picker instead of Pass/Fail — `None` for an ordinary pass/fail
    # criterion, unchanged from before this ticket.
    levels: list[RubricLevelOut] | None = None


class ResolveEscalationIn(BaseModel):
    expected_revision: DbInt = Field(strict=True, ge=0)
    # "needs_document" (V-068 AC2, DECIDED 2026-08-16): a third option that
    # isn't a guess — excludes the criterion from the composite like
    # `not_applicable`, never blocks the decision.
    # "mark_level" (V-069 AC4): the resolution vocabulary for a levelled
    # criterion — requires `level` below.
    resolution: Literal["accept_majority", "mark_pass", "mark_fail", "needs_document", "mark_level"]
    # Ordinary pending grades may omit comments; keep a string in the record.
    reason: DbText = ""
    # V-069 AC4: required (and only meaningful) when resolution is
    # "mark_level" — the level's own ordinal, matched against the
    # criterion's own scale server-side (never trusted as a name/points
    # pair the client could get wrong).
    level: DbInt | None = None

    @field_validator("reason")
    @classmethod
    def _normalize_comment(cls, value: str) -> str:
        return value.strip()

    @model_validator(mode="after")
    def _exception_reason_meets_the_minimum(self) -> "ResolveEscalationIn":
        if self.resolution in {"needs_document", "accept_majority"}:
            minimum = get_settings().resolution_reason_min_length
            if len(self.reason) < minimum:
                raise ValueError(f"reason must be at least {minimum} characters")
        return self


class ResolveEscalationOut(BaseModel):
    check_result_id: int
    outcome: str
    score: float | None
    # The recomputed report state (AC: "resolution updates score + status
    # live") — the frontend never has to guess whether a second fetch is
    # needed.
    report: ReportOut


class FlagSummaryOut(BaseModel):
    """BUG-033: the report's own flags list (F4-F7) — deliberately a
    smaller field set than `flags.schemas.FlagOut`. A summary row's job
    is "enough to decide whether to click," not "enough to skip
    clicking" — Zhang/Liao/Bellamy (FAccT 2020) and Bansal et al. (CHI
    2021), already cited in this project's agent research (RESEARCH.md
    §11), found more explanatory text around a verdict does not improve
    calibration and can increase blind acceptance. `confidence`,
    `override_reason`, `ai_verdict_summary`, `ai_reasoning`, and
    `annotation` stay detail-page-only (`/flags/{id}`, design review
    spec, 2026-08-13).

    `problem_kind` (V-071 AC9) is not an exception to that rule -- it is
    the same `detail["kind"]` closed-vocabulary string
    `app.report.scoring.flag_ai_verdict_summary` already reads, a
    category label (which of a small enumerated set this is), never
    prose (why it matters or how confident the check was). The excluded
    fields above all carry reasoning or a confidence signal; this one
    carries neither, and sits alongside `check_kind`/`severity` in kind,
    not alongside `ai_reasoning`."""

    id: int
    # The finding's number in the check, the same for every reader (the
    # instructor and each panelist): its place by check family, severity and
    # then id, not moved by a dismissal. 1-based.
    ordinal: int = 0
    # What the finding is called, the same wording on every screen.
    title: str | None = None
    check_kind: str
    severity: str
    criterion_text: str | None
    evidence_excerpt: str
    page_anchor: str
    overridden: bool
    affects_readiness: bool = True
    readiness_exclusion_reason: str | None = None
    # V-072 (F7.4): distinguishes a passage-level reuse flag from today's
    # whole-document/chapter-level ones (same `check_kind`,
    # `originality_reuse`) -- lets the passage-pair exploration panel
    # list exactly its own scored matches without inventing a second
    # request. False for every non-F7.4 flag, including every other
    # check kind.
    is_passage_level: bool = False
    # BUG-097 (presentation-only remedy, owner ruling 2026-08-24): mirrors
    # FlagOut's own field (app/flags/schemas.py) -- see that class's
    # docstring. Drives the flags panel's "first-ever check" group note,
    # scoped to the originality_reuse group only.
    first_upload_context: bool = False
    # BUG-078 (UX review finding, live-reproduced): mirrors FlagOut's own
    # field -- without this, the panel's `overridden` pill read "Overridden"
    # for a flag the instructor actually CONFIRMED, conflating exactly what
    # `FlagDetail.tsx`'s own terminal banner is careful never to conflate
    # (confirming isn't disagreeing with anything).
    confirmed_citation_source: bool = False
    # V-071 AC9: the flag's `detail["kind"]` (e.g. "grim_inconsistent",
    # "unverifiable_not_found") -- the same closed vocabulary
    # `flag_ai_verdict_summary` reads. The frontend maps a known subset to
    # a short, honest problem label; an unmapped or absent kind renders no
    # label rather than a guessed one (`frontend/src/domain/problemLabel.ts`).
    problem_kind: str | None = None
    # BUG-518: confirmed by the instructor as a real issue (still counted).
    finding_confirmed: bool = False
    # BUG-517: the citation a citation-integrity finding is about, as written
    # (in-text citation or reference entry), with its parsed authors/year.
    # None for every other finding and for rows saved before it existed.
    cited_text: str | None = None
    cited_authors: list[str] | None = None
    cited_year: str | None = None
    citation_metadata_review_warning: Literal["quoted_title_projection_unverified"] | None = None
    # BUG-141: an opaque archive identifier used only to establish finding
    # identity across whole-document/chapter/passage locations. This is the
    # same non-identifying reference already disclosed by F7 evidence; never
    # expose `matched_group_label` or any other instructor-private metadata.
    matched_ref: int | None = None
    # BUG-674: every Library record a finding matched, in match order (a
    # resubmission can match several of the instructor's own records). The
    # first is `matched_ref`; older findings list only that one.
    matched_refs: list[int] = Field(default_factory=list)


class FlagRegionOut(BaseModel):
    """V-065 AC1-4: what the manuscript viewer can actually do with one
    flag's anchor. `kind` is never fabricated past what
    `app.ingest.regions.recover_region` measured it can recover (real
    47-page manuscript, 2026-08-19): "bbox" only when a precise box was
    found on the page; "page_only" is an honest degraded state (the page
    is real, no box is), not an error."""

    flag_id: int
    kind: Literal[
        "page_bbox",
        "page_only",
        "reference_list",
        "reference_position",
        "section",
        "whole_document",
        "paragraph_only",
        "unavailable",
    ]
    page: int | None
    end_page: int | None
    bbox: tuple[float, float, float, float] | None
    all_bboxes: list[tuple[float, float, float, float]]
    paragraph: int | None
    index: int | None


class ManuscriptViewerOut(BaseModel):
    """V-065 AC1/7: what screen 4h's "open the manuscript" action loads.
    `source_format` decides which pane the frontend renders (PDF.js vs
    extracted text, decided 2026-08-19 — see V-065.md Q1) — never
    guessed client-side from the byte content."""

    manuscript_id: int
    original_filename: str | None
    source_format: Literal["pdf", "docx", "unknown"]
    available: bool
    # Populated only when `available` is False — the reason is always
    # stated, never a silent empty pane (ground rule 3 / AC7).
    unavailable_reason: str | None
    purged_at: datetime | None
    page_count: int | None
    regions: list[FlagRegionOut]


class DocumentParagraphOut(BaseModel):
    """V-065 AC1 (DOCX gap): one paragraph of the reconstructed-text pane.
    `paragraph` is `TextBlock.paragraph` verbatim (0-based body-item
    ordinal, `app/ingest/schemas.py`) -- the SAME number `¶{paragraph}`
    anchors already carry, so the frontend can match a flag's region to
    a paragraph by simple equality, no re-indexing. `heading_level` is
    cross-referenced from `section_tree` (1 = chapter), None for an
    ordinary body paragraph -- design review spec (2026-08-22): lets the
    reader render real heading structure instead of an undifferentiated
    wall of text, a real accessibility gain the PDF pane has no
    equivalent for."""

    paragraph: int
    text: str
    heading_level: int | None


class DocumentTableOut(BaseModel):
    paragraph: int
    rows: list[list[str]]
    native_cells: list["NativeMathTableCellOut"] = Field(default_factory=list)


class DocumentImageOut(BaseModel):
    image_index: int
    paragraph: int
    available: bool
    source_alt_text: str | None = None
    width_px: int | None = None
    height_px: int | None = None
    unavailable_reason: str | None = None
    figure_reading: FigureReading | None = None


class NativeMathSourcePieceOut(BaseModel):
    kind: Literal["text", "native_math"]
    text: str | None = None
    occurrence: int | None = Field(default=None, ge=0)


class NativeMathSourceContainerOut(BaseModel):
    paragraph: int | None = Field(default=None, ge=0)
    kind: Literal["paragraph", "table_cell"]
    pieces: list[NativeMathSourcePieceOut]


class NativeMathTableCellOut(BaseModel):
    display_coordinates: list[tuple[int, int]]
    pieces: list[NativeMathSourcePieceOut]


class NativeMathSourceOut(BaseModel):
    state: Literal["complete", "not_recorded", "unavailable", "not_applicable"]
    scope: Literal["main_document_body"] = "main_document_body"
    occurrence_count: int | None = Field(default=None, ge=0)
    containers: list[NativeMathSourceContainerOut] = Field(default_factory=list)


class DocumentParagraphsOut(BaseModel):
    paragraphs: list[DocumentParagraphOut]
    tables: list[DocumentTableOut] = Field(default_factory=list)
    images: list[DocumentImageOut] = Field(default_factory=list)
    omitted_image_occurrences: int = 0
    native_math: NativeMathSourceOut | None = None


class ExcludedReuseMatchOut(BaseModel):
    """V-072 (F7.4), design review spec (2026-08-20) §4.2/§4.3: a passage
    match that the default policy excludes from scoring (own or matched
    side falls inside the reference list or a detected block quote) —
    revealed only when the instructor turns on the corresponding
    exploration toggle. NEVER a `Flag` row (never scored, never persisted
    as one) — `id` is a request-scoped string, not a `Flag.id`, so it can
    never be confused with one client-side.

    `own_region` reuses `FlagRegionOut`'s exact shape (including a
    `flag_id`, set to a synthetic negative int here per the spec's own
    call — reusing the existing type over inventing a near-duplicate one
    with `flag_id` removed) so `PdfPane`'s own highlight/anchor mechanism
    needs no widening to render it."""

    id: str
    own_excerpt: str
    own_context_before: str | None
    own_context_after: str | None
    own_region: FlagRegionOut
    matched_ref: int
    matched_excerpt: str
    matched_context_before: str | None
    matched_context_after: str | None
    context_words_each_side: int
    similarity: float
    level: str
    literal_overlap: dict | None = None
    excluded_reason: list[Literal["reference_list", "block_quote"]]


class ReuseMatchesOut(BaseModel):
    """V-072 (F7.4): the exploration panel's data source. `archive_size_n`
    is the PASSAGE archive's own count (ticket AC5: "a thin archive must
    not make passage matching look authoritative") — always shown, even 0,
    same cold-start-honesty convention as every other `archive_size_n`
    already in this codebase."""

    passage_archive_size_n: int
    matches: list[ExcludedReuseMatchOut]
    n_source_candidates_withheld: int = Field(default=0, ge=0)
    literal_retrieval: dict | None = None


class PageEvidenceImageOut(BaseModel):
    """V-070: one flag's rendered-submitted-page evidence for the PDF
    export ONLY -- never serialized over HTTP (`ReportExportData` is
    consumed directly by `build_report_pdf`, never returned as a response
    model, so a large `image_png` blob never reaches a JSON response).
    `image_png` is None whenever no honest image could be produced for
    this flag -- `reason` is ALWAYS set in that case (AC3: purged source,
    DOCX source, and an unrecoverable anchor each get an explicit stated
    reason, never a silent omission)."""

    image_png: bytes | None
    page: int | None
    reason: str | None
    reason_code: Literal["docx_layout"] | None = None


class ExportComparisonOut(BaseModel):
    """Only stored, already-public evidence; never a new comparison or calculation."""

    label: str
    text: str
    anchor: str | None = None


class FlagExportDetailOut(BaseModel):
    """Print allowlist. Deliberately has no annotation or arbitrary detail payload."""

    issue: str | None = None
    reasoning: str | None = None
    source_identifier: str | None = None
    comparisons: list[ExportComparisonOut] = Field(default_factory=list)
    override_reason: str | None = None
    finding_confirm_note: str | None = None
    finding_confirmed_at: datetime | None = None
    evidence_unavailable: bool = False
    evidence_is_summary: bool = False
    current_guidance: str | None = None
    recorded_explanation_withheld: bool = False
    citation_metadata_review_warning: Literal["quoted_title_projection_unverified"] | None = None


class UnassessedReferenceOut(BaseModel):
    """Index into the saved reference list, not a new current-parser interpretation."""

    reference_order_index: int = Field(ge=0)
    status: str
    reason: str | None = None
    lookup_attempted: bool


class SourceEvidencePrintOut(BaseModel):
    """One saved evidence role and its own source image; export only."""

    reference_id: str
    criterion_id: int | None
    flag_id: int | None
    role: str
    index: int
    quote: str
    anchor: str | None
    placement_state: Literal["text_layer_match", "page_only", "paragraph_only", "unavailable"]
    image: PageEvidenceImageOut
    max_print_height: float | None = Field(default=None, gt=0)


class CommentExportOut(BaseModel):
    """V-104: one comment as the PDF export prints it, already in page
    order. `place` is a reader-facing label ("Page 3", "Extracted paragraph
    12"); `quote` is the text the commenter selected, and `quote_verified`
    says whether it was found in the manuscript when the comment was saved.
    `author_role` is None when the author's account was deleted. Text fields
    are plain text and are escaped when printed."""

    author_name: str
    author_role: Literal["instructor", "panelist"] | None
    place: str
    quote: str | None
    quote_verified: bool = False
    body: str
    created_at: datetime
    edited: bool


class ReportExportData(BaseModel):
    """V-039: everything the PDF export needs, gathered once. `flags`
    mirrors the report's own flags panel (BUG-033) exactly -- the export
    is a print-adapted view of the same instructor-facing data, never a
    second source of truth. `archive_size_n` is None when the F7 check
    never ran (no embeddable content extracted) -- an honest gap, not a
    fabricated zero.

    `page_images` (V-070) is keyed by `FlagSummaryOut.id`, one entry per
    flag in `flags` -- built by `app.report.page_images.build_page_evidence_images`
    from the SAME anchor-recovery mechanism (`app.ingest.regions.recover_region`)
    V-065's manuscript viewer already uses, per both tickets' own Q5."""

    report: ReportOut
    flags: list[FlagSummaryOut]
    archive_size_n: int | None
    page_images: dict[int, PageEvidenceImageOut] = {}
    flag_details: dict[int, FlagExportDetailOut] = Field(default_factory=dict)
    unassessed_references: list[UnassessedReferenceOut] = Field(default_factory=list)
    source_format: Literal["pdf", "docx", "unknown"] = "unknown"
    # None is legacy payload absence; [] is an authoritative empty collection.
    source_evidence: list[SourceEvidencePrintOut] | None = None
    # V-104: live comments in page order; the section is printed only when
    # there is at least one.
    comments: list[CommentExportOut] = Field(default_factory=list)
