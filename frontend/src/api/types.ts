// API response types — defined once, imported everywhere (CODING.md §3).
// Mirrors the backend pydantic schemas; keep in sync by hand (no codegen
// yet — small enough surface that a mismatch shows up immediately in the
// gallery/Playwright checks).

export interface Instructor {
  id: number;
  email: string;
  display_name: string;
  onboarding_dismissed_at: string | null;
}

export interface SessionStatusOut {
  instructor: Instructor | null;
}

// BUG-092: "not_assessable" -- a real defense-day/physical requirement
// (e.g. "brings three bound copies") no manuscript could ever settle.
// Routed to a terminal `not_applicable` result, never AI-graded, never
// escalated.
export type CriterionType = "structural" | "semantic" | "not_assessable";

// V-069 AC1: one rung of a criterion's own graded performance scale, as
// captured at decomposition (or hand-edit) time -- structured data, never
// prose squashed into `evidence`.
export interface RubricLevel {
  level: number;
  name: string;
  descriptor: string;
  points: number;
  // BUG-566: where the server found this descriptor in the uploaded format.
  // Absent on levels prepared before descriptors were checked. Server-owned:
  // the review screen sends it back unchanged and never builds one.
  source?: RubricLevelSource;
}

export interface RubricLevelSource {
  match: "exact" | "unmatched";
  // Null for a DOCX format, which has no pages.
  page: number | null;
  table: number | null;
  // 1-based; null when the text was found outside a table.
  row: number | null;
  col: number | null;
  cell_text: string | null;
  row_label: string | null;
  column_heading: string | null;
}

export type RubricIssueCode =
  | "not_in_source" | "joins_cells" | "partial_cell" | "not_one_row"
  | "wrong_row" | "shared_cell" | "level_left_out" | "other";

// "compared_whole_format" is only for an item about the whole format.
export type RubricAcknowledgementReason = "document_wording" | "outside_table" | "compared_whole_format" | "other";

export interface RubricIssueDetail {
  id: number;
  criterion_id: number | null;
  // Null means the issue is about the criterion's whole row.
  level: number | null;
  code: RubricIssueCode | string;
  message: string;
  status: "open" | "resolved" | "acknowledged";
  resolution: {
    kind: "acknowledged" | "rechecked" | "criterion_removed";
    reason_code: RubricAcknowledgementReason | null;
    note: string | null;
    by_instructor_id: number | null;
    by_name: string | null;
    at: string;
  } | null;
}

export interface RubricSourceSummary {
  // Sorted; the first page is the copy that was read.
  copy_pages: number[];
  withheld_count: number;
}

export interface Criterion {
  id: number;
  type: CriterionType;
  text: string;
  evidence: string | null;
  weight: number;
  position: number;
  // V-069: null/absent for an ordinary pass/fail criterion (the common
  // case, and every criterion before this shipped) -- present only for a
  // criterion the source document itself describes as a graded scale.
  // Optional (though the real API always sends the key), same convention
  // as EscalatedItemOut.injection_suspected below: hand-written fixtures
  // that predate this ticket don't need every one of them updated just to
  // keep compiling.
  levels?: RubricLevel[] | null;
}

// V-092: the citation recency note. Each value says where it came from:
// "format" when this format set it, "default" when the configured default applies.
export type RecencyReferenceYearBasis = "manuscript_year" | "check_date";
export type RecencySettingSource = "format" | "default";

export interface CitationRecencySettingsOut {
  enabled: boolean;
  window_years: number;
  reference_year_basis: RecencyReferenceYearBasis;
  counts_toward_readiness: boolean;
  setting_sources: Partial<Record<"enabled" | "window_years" | "reference_year_basis" | "counts_toward_readiness", RecencySettingSource>>;
  // The saved setting no longer validates; checks report recency as unassessed.
  saved_setting_invalid?: boolean;
}

export interface CitationRecencySettingsIn {
  enabled?: boolean | null;
  window_years?: number | null;
  reference_year_basis?: RecencyReferenceYearBasis | null;
  counts_toward_readiness?: boolean | null;
}

export interface CitationRecencySummaryOut {
  status: "assessed" | "unassessed" | "off";
  unassessed_reason?: string | null;
  enabled_source?: RecencySettingSource | null;
  window_years?: number | null;
  window_source?: RecencySettingSource | null;
  counts_toward_readiness?: boolean | null;
  reference_year?: number | null;
  reference_year_basis?: RecencyReferenceYearBasis | null;
  reference_year_evidence_text?: string | null;
  reference_year_evidence_anchor?: string | null;
  reference_year_fallback_reason?: string | null;
  oldest_year_in_window?: number | null;
  n_references: number;
  n_dated: number;
  n_outside_window: number;
  n_within_window: number;
  n_dated_after_reference_year: number;
  n_year_not_readable: number;
  year_not_readable_reasons?: Record<string, number>;
  year_not_readable_reference_numbers?: number[];
  // Why only part of the list was dated ("reference_membership_partial").
  scope_limit_reason?: string | null;
}

export interface Rubric {
  id: number;
  rubric_family_id: string;
  citation_recency?: CitationRecencySettingsOut | null;
  version: number;
  title: string;
  parse_status: "parsed" | "needs_review";
  parse_issues: string[] | null;
  is_active: boolean;
  is_latest_version: boolean;
  can_edit_criteria?: boolean;
  // BUG-566: optional so older responses and fixtures still read. Null on
  // versions prepared before descriptors were checked.
  revision?: number;
  source_summary?: RubricSourceSummary | null;
  parse_issue_details?: RubricIssueDetail[] | null;
  criteria: Criterion[];
}

export interface RubricListItem {
  id: number;
  rubric_family_id: string;
  version: number;
  title: string;
  is_active: boolean;
  created_at: string;
  criteria_count: number;
  report_count: number;
  // The programs this rubric is offered for, a family-level setting. Empty
  // means every program; never guessed.
  program_ids: number[];
  programs: string[];
  /** Deprecated: the first of `programs`. Use `programs`. */
  program: string | null;
}

export type IngestFailureReason = "file_too_large" | "unreadable_format" | "extraction_failed";

export interface ManuscriptListItem {
  id: number;
  // Older API responses may omit this; current responses record deletion.
  purged_at?: string | null;
  group_label: string;
  // BUG-022: group_label defaults to "Ungrouped" and can't distinguish
  // two manuscripts alone; null for rows ingested before this field
  // existed.
  original_filename: string | null;
  ingest_status: "pending" | "processing" | "done" | "failed";
  ingest_failure_reason: IngestFailureReason | null;
  // BUG-066: the specific vetted message the failing check computed (real
  // MB/page numbers from config), when a safe one exists. Null for the
  // catch-all "extraction_failed" reason and for rows ingested before this
  // field existed -- the UI falls back to a generic per-reason sentence,
  // never fabricates a number.
  ingest_failure_detail: string | null;
  created_at: string;
  latest_check_run_id: number | null;
  latest_check_run_status: CheckRunStatus | null;
  // The latest DONE run specifically -- can differ from
  // latest_check_run_id when a newer re-run failed or is still running,
  // so a valid prior report never goes unreachable (backend review
  // finding on BUG-012, V-055).
  latest_done_check_run_id: number | null;
  // V-038: the latest DONE run's decision, if any -- sourced from the
  // SAME run latest_done_check_run_id points at.
  latest_decision: Decision | null;
  latest_readiness: ReadinessStatus | null;
  // V-041 / UX review finding: which rubric FAMILY the latest DONE run
  // used -- lets a bulk re-run UI exclude a manuscript checked only
  // under a completely unrelated format, instead of defaulting it to
  // selected and burning quota grading it against the wrong rubric.
  latest_done_rubric_family_id: string | null;
  // V-071 (AC1): how many of the latest done run's criteria are escalated
  // and awaiting review -- lets the row itself say "this one needs you"
  // instead of only a dashboard-wide total with nothing to point at.
  escalations_awaiting_review: number;
  // V-062 (AC5): the manuscript's group's program, sourced through the
  // Group entity. null = "Not set" -- never guessed, same convention as
  // ingest_failure_reason.
  program: string | null;
}

// V-062: a real Group entity, replacing free-text group_label as the
// identity mechanism. A Group is created implicitly by uploading with its
// name; its owner can correct the name and title (PATCH /groups/{id}).
export interface GroupOut {
  id: number;
  name: string;
  program: string | null;
  /** The capstone title; null when none was recorded. */
  title?: string | null;
}

/** Body of PATCH /groups/{id}. Only the fields sent change; an empty title clears it. */
export interface GroupUpdateIn {
  name?: string;
  title?: string;
}

export interface ProgramOut {
  id: number;
  name: string;
}

export interface PaginatedManuscripts {
  items: ManuscriptListItem[];
  total: number;
  page: number;
  page_size: number;
}

/** Response of `POST /manuscripts/ingest` (V-059) -- what the upload
 * screen shows immediately after a successful upload. `section_tree` is
 * deliberately omitted -- nothing in this UI renders it. */
// V-063: a proposed value plus WHERE it came from (page/paragraph
// anchor) -- the same evidence standard the rest of the product is held
// to (screens 4h/4i already use this "value + anchor" shape).
export interface AnchoredValue {
  value: string;
  anchor: string;
}

export interface TitlePageProposal {
  title: AnchoredValue | null;
  short_name: AnchoredValue | null;
  members: AnchoredValue[];
  program: AnchoredValue | null;
  adviser: AnchoredValue | null;
  // true = nothing usable found at all (e.g. an image-only scan) -- a
  // PARTIAL proposal (title found, no members) is NOT a failure and is
  // shown as-is, gaps included, never fabricated.
  extraction_failed: boolean;
}

export interface ConfirmGroupResponse {
  group_id: number;
  group_label: string;
  program: string | null;
  // V-066: null unless this confirm was the group's FIRST (a later
  // manuscript matched into an existing group never overwrites it).
  title: string | null;
  // true = an existing group was matched (a real resubmission); false =
  // a brand-new group was created.
  matched: boolean;
  outcome: "created" | "matched" | "unchanged";
}

export interface CurrentGroup {
  id: number;
  name: string;
  member_names: string[];
  program_id: number | null;
  program: string | null;
  title: string | null;
}

export interface ManuscriptGroup {
  manuscript_id: number;
  group: CurrentGroup | null;
  confirmation: "recorded" | "not_recorded";
}

// V-063 (owner's call, 2026-08-19): rule 3 of the matching rule (ticket's
// DECIDED section, "PROPOSE the match, do not apply it") surfaced to the
// confirm form BEFORE the instructor confirms, not only disclosed after
// the fact via a disambiguating suffix.
export interface GroupCollisionOut {
  collision: boolean;
  existing_group_name: string | null;
}

// checked + unclear + not_checked is the number of images; the reasons from
// no_cue on add up to not_checked.
export interface ImageReadingSummary {
  /** Readings that completed, one model call each. */
  checked: number;
  /** Of those, how many held a table or an equation read with confidence. */
  with_content: number;
  /** Read, but the answer could not be validated or was too uncertain. */
  unclear: number;
  not_checked: number;
  no_cue: number;
  too_small: number;
  /** No page position to read from; every image in a Word file. */
  unsupported: number;
  over_limit: number;
  unavailable: number;
  not_requested: number;
}

export interface IngestSummary {
  manuscript_id: number;
  // BUG-043: echoes back what the server actually persisted, so a client
  // that sent a group label has a way to notice if it was ever dropped.
  group_label: string;
  ingest_status: string;
  page_count: number;
  anchor_kind: "page" | "paragraph";
  image_only: boolean;
  text_chars: number;
  images: number;
  tables: number;
  equations: number;
  citations: number;
  vision_status: "none" | "done" | "unavailable";
  // What the upload's image reading did. Absent for older uploads, or when
  // the counts did not add up (the receipt is still accepted without them).
  image_reading?: ImageReadingSummary;
  notes: string[];
  // V-063: the auto-proposed group/program, deterministically extracted
  // from the title page -- the confirm dialog's own data source.
  group_proposal: TitlePageProposal;
  // BUG-234: a prior byte-identical upload owned by the signed-in
  // instructor. Null for a new file and for every cross-account hash match.
  existing_upload: {
    manuscript_id: number;
    created_at: string;
    original_filename: string | null;
    purged_at: string | null;
  } | null;
}

export type CheckRunStatus =
  | "queued"
  | "ingesting"
  | "structural"
  | "semantic"
  | "integrity"
  | "aggregating"
  | "done"
  | "failed"
  | "cancelled";

export type ReadinessStatus =
  | "ready"
  | "conditionally_ready"
  | "not_ready"
  | "needs_review";

export interface StageEntry {
  status: string;
  n_criteria?: number;
  /** Only present when this stage actually degraded (screen 4g, V-055) —
   * never set on a clean run, so its presence alone is the check. */
  degraded_count?: number;
  degraded_code?: string;
  note?: string;
  [key: string]: unknown;
}

export interface StageStatus {
  stages?: Record<string, StageEntry>;
  blocked?: { code: string; message: string; resume_at: string | null };
  failed?: { code: string; message: string };
}

export interface CheckRun {
  id: number;
  manuscript_id: number;
  rubric_id: number;
  status: CheckRunStatus;
  stage_status: StageStatus | null;
  cancel_requested_at: string | null;
  /** Deprecated: always null on current APIs; older numbers do not predict execution order. */
  queue_position: number | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  manuscript_group_label: string | null;
  manuscript_original_filename: string | null;
  manuscript_uploaded_at: string | null;
  rubric_title: string | null;
}

export interface EvidenceItem {
  quote: string;
  anchor: string;
}

/** Present only when an instructor resolved this criterion out of the
 * escalation panel — the report must show this distinctly, never as an
 * ordinary AI-graded row (V-055 review). */
export interface ResolutionOut {
  type: EscalationResolution;
  reason: string;
  ai_majority_verdict: string | null;
}

// BUG-044 (High, live-reproduced): `ResultsTable`/`DecisionSummary`/
// `explainer` are shared between the instructor's own authenticated
// report (Report.tsx) and the public, unauthenticated adviser view
// (AdviserView.tsx) -- before this fix they typed their props as the
// full `ReportOut`/`CriterionResultOut` directly, so the public payload
// (`SharedReportOut`) being typed as literally `ReportOut` meant any
// field ever added to it (V-041's `previous_status`, the per-criterion
// `resolution` -- the instructor's own private override reasoning) was
// silently readable by anyone with the link, no cookie required. These
// two "*Common" interfaces are the actual security boundary now: they
// name exactly the fields safe for a public reader, and both `ReportOut`
// and the new `PublicReportOut` below satisfy them structurally --
// adding a field to `ReportOut` alone can never again make it reach a
// shared component's public rendering path.
export type CriterionRuleFacts =
  | { rule_id: "required_section_present"; target: string; matched_title?: string | null }
  | { rule_id: "section_order"; checked_sections: string[] }
  | { rule_id: "page_limit" | "reference_count_min_max"; actual_count: number; expected: { kind: "min" | "max" | "exact" | "range"; low: number; high?: number | null } }
  | { rule_id: "section_word_count"; section_title: string; counted_until: string; actual_words: number; excluded_lines: number; expected: { kind: "min" | "max" | "exact" | "range"; low: number; high?: number | null } }
  | { rule_id: "table_formatting_presence"; total_tables: number; captioned: number }
  | { rule_id: "margins_spacing"; checked_pages_or_sections?: number | null; side?: "left" | "top" | "right" | "bottom" | null; actual_pts?: number | null }
  | { rule_id: "citation_style_sniff"; threshold_relation: "met" | "below" };

/** How the submitted sheets scored one criterion: counts per level, never names. */
export interface PanelCriterionLevels {
  n_scored: number;
  levels: { level_name: string; count: number }[];
  /** Null until two sheets have scored it. */
  agree: boolean | null;
}

export interface ResultRowCommon {
  panel_levels?: PanelCriterionLevels | null;
  /** Whose level this is: the system's suggestion, or one recorded before panels. Never a panel score. */
  level_label?: string | null;
  criterion_id: number;
  text: string;
  type: CriterionType;
  // D-023: the raw relative weight (no required total) -- kept for
  // completeness but NOT what the UI displays; see `weight_importance`.
  weight: number;
  // D-023 (BUG-051/052/098): this criterion's weight bucketed into the
  // same Low/Medium/High scale flag severity uses (`SeverityTag.tsx`),
  // computed server-side from its share of this run's total weight --
  // never rendered as a raw percentage, which asserted a scale a
  // relative value doesn't have.
  weight_importance: "low" | "med" | "high";
  kind: string;
  outcome:
    | "passed"
    | "failed"
    | "escalated"
    | "not_applicable"
    | "unverifiable"
    | "api_down"
    | "quota_exhausted";
  score: number | null;
  basis: string | null;
  anchor: string | null;
  reasoning: string | null;
  reason: string | null;
  evidence: EvidenceItem[];
  rule_facts?: CriterionRuleFacts | null;
  rule_scope_unconfirmed?: boolean;
  // Optional, not absent: `CriterionResultOut` (instructor-facing) always
  // carries a real value; `PublicCriterionResultOut` (BUG-044) doesn't
  // declare the field at all, which TypeScript treats as compatible with
  // an optional property here -- `if (row.resolution)` reads correctly
  // either way.
  resolution?: ResolutionOut | null;
  /** V-069 (UX review finding): the bare FACT of being resolved, safe to
   * publish even where the private reasoning (`resolution`) isn't --
   * `PublicCriterionResultOut` sets this without `resolution` at all;
   * `CriterionResultOut` never sets it (its own `resolution` already says
   * so). `sourceCaption()` checks both, since only one is ever present. */
  resolved?: boolean;
  // V-069 AC2: present only for a levelled criterion's decided result --
  // the level NAME is the judgment (owner-approved treatment); points/
  // max_points ride along for the RATING transcription only. Optional
  // (though the real API always sends the key), same `resolution?`
  // convention immediately above.
  level?: CriterionLevel | null;
}

// V-069 AC2: a decided levelled criterion's own rung.
export interface CriterionLevel {
  name: string;
  ordinal: number;
  points: number;
  max_points: number;
}

export interface CriterionSourceCoverage {
  native_math_coverage_version: "v1" | null;
  native_math_inventory_state: "complete" | "not_recorded" | "unavailable" | "not_applicable";
  native_math_inventory_scope: "main_document_body" | null;
  n_native_equations_unassessed: number | null;
  n_native_equations_unlocated: number | null;
  native_math_excluded_paragraphs: number[];
  native_math_coverage_items: { paragraph: number | null; kind: "paragraph" | "table_cell"; n_occurrences: number }[];
  /** PDF pages left out because their reading order could not be established. */
  unread_pages?: number[];
  /** The manuscript has images; grading reads text only, so none reached this assessment. */
  images_not_assessed?: boolean;
}

export interface CriterionResultOut extends ResultRowCommon {
  source_coverage?: CriterionSourceCoverage | null;
  resolution: ResolutionOut | null;
  /** How an automatic grade was chosen (grading policy "decide"); absent
   * once an instructor records a judgment or when the AI did not grade. */
  decision_basis?: "single_verified_pass" | "lower_of_two" | "middle_of_three" | null;
  /** Why the AI left the criterion ungraded: "evidence_not_located" or
   * "evidence_already_used" (the quote is in the source but was another criterion's evidence). */
  reason_codes?: string[] | null;
  support_caution?: string | null;
  support_caution_scope?: boolean;
  support_check_incomplete?: boolean;
  later_note?: string | null;
  agreeing_passes?: number | null;
  grading_passes?: number | null;
  /** V-087: each grading pass's choice, in pass order, for AI-decided grades;
   * null is a pass with no usable grade. Absent once the instructor judges. */
  votes?: (string | null)[] | null;
  /** Private write identity; older retained client fixtures may lack these fields. */
  check_result_id?: number;
  judgment_revision?: number | null;
}

/** BUG-044 fix: the public, unauthenticated adviser view's per-criterion
 * row. Deliberately does NOT extend `CriterionResultOut` or declare a
 * `resolution` field -- see `ResultRowCommon`'s own comment. */
export interface PublicCriterionResultOut extends ResultRowCommon {
  /** V-087: how an automatic grade was chosen, for the adviser view. Null when
   * the instructor set the grade; absent from older shared reports. */
  decision_basis?: CriterionResultOut["decision_basis"];
  support_caution?: string | null;
  support_caution_scope?: boolean;
  support_check_incomplete?: boolean;
  later_note?: string | null;
  agreeing_passes?: number | null;
  grading_passes?: number | null;
}

// BUG-049: "fake" (fixture data, no real Gemini call), "real", or "unknown"
// (a row/run that predates this field). BUG-219 reuses this exact
// vocabulary for the audit log's own per-row derivation rather than
// inventing a second one for the same fact — previously duplicated inline
// on ReportCommon.llm_mode and FlagOut.llm_mode; extracted here so a third
// copy (AuditLogSummary.llm_execution_mode, below) doesn't make it three.
export type LLMMode = "fake" | "real" | "unknown";

export interface ReportCommon {
  status: "ready" | "conditionally_ready" | "not_ready" | "needs_review";
  composite_score: number | null;
  thresholds: { ready_min_score: number; not_ready_max_score: number };
  reason: string | null;
  flag_deduction: number;
  unresolved_high_flag_count: number;
  // V-038 (F8.5) — the terminal gate. `decision` is null until the
  // instructor decides; once set, the report is frozen until an explicit
  // reopen.
  decision: Decision | null;
  decided_at: string | null;
  // V-040's ShareModal.tsx/DecisionModal.tsx copy already discloses this
  // specifically before an instructor shares or writes one -- the one
  // decision-adjacent field the public payload legitimately carries too.
  decision_note: string | null;
  // False when the rubric used for this run is no longer the active
  // version for its family.
  rubric_is_current: boolean;
  // BUG-049: shown wherever this report's verdict is shown so fixture-
  // derived flags/scores can never be mistaken for real findings about
  // the manuscript.
  llm_mode: LLMMode;
  // BUG-052: whether the rubric this run graded against was confirmed
  // while the parser's own coverage gate still flagged it as needing
  // manual completion -- survives activation now (it used to be silently
  // wiped the instant Confirm was clicked) so the report can keep
  // disclosing that the measuring instrument was flagged.
  rubric_needs_review: boolean;
  rubric_parse_issues: string[] | null;
  // V-069 AC2/AC3/AC5: the rubric's own institutional RATING, transcribed
  // -- null whenever no criterion in this rubric is levelled (the common
  // case gains no new visible field). Deliberately published to both
  // audiences, same reasoning BUG-052 already applied to
  // rubric_needs_review above. Optional (though the real API always sends
  // the key), same fixture-compatibility convention used throughout this
  // file for a field added after existing hand-written test mocks.
  levelled_rating?: LevelledRating | null;
  /** V-077: what the originality check compared against; null when the run
   * has no originality result. */
  originality_scope?: OriginalityScope | null;
  statistical_check_scope?: StatisticalCheckScopeOut | null;
  // V-092: null for runs before the recency note existed.
  citation_recency?: CitationRecencySummaryOut | null;
}

/** Saved processing/applicability only; findings and coverage remain separate. */
export interface ReconstructionScopeOut {
  state: "candidate_found" | "incomplete" | "not_applicable" | "not_recorded";
  considered_rows: number | null;
  attempted_rows: number | null;
  compatible_rows: number | null;
  unassessed_rows: number | null;
}

export interface StatisticalCheckScopeOut {
  state: "completed" | "not_applicable" | "incomplete" | "not_recorded";
  unassessed_descriptive_rows?: number;
  reconstruction?: ReconstructionScopeOut | null;
}

// V-069 AC2: the rubric's own RATING formula, transcribed -- never merged
// into `composite_score` (see the backend's `app.report.rating` module
// docstring for why the two may legitimately disagree).
export interface LevelledRating {
  achieved_points: number;
  max_points: number;
  rating_percent: number;
  n_decided: number;
  n_levelled: number;
}

/** BUG-125: on-screen disclosure that an F4/F5 integrity check did not
 * fully execute -- BUG-073 made `CheckResult.outcome` honest about this
 * (never a masked "passed" when pairs were skipped), but nothing surfaced
 * it here until now. A narrow, explicit projection of `CheckResult.detail`,
 * never a passthrough. */
export interface IntegrityCheckStatusOut {
  check_kind: "internal_agreement" | "citation_integrity" | "statistical_forensics" | "originality_reuse";
  outcome: "unverifiable" | "api_down" | "quota_exhausted" | "escalated";
  n_skipped_quota: number;
  n_skipped_api_down: number;
  n_skipped_parse_failure: number;
  coverage_reason?: string | null;
  n_metadata_skipped_insufficient?: number;
  n_linkage_unassessed?: number;
  n_source_pages_unassessed?: number;
  // Page numbers behind n_source_pages_unassessed, when the check records them.
  source_pages_unassessed?: number[] | null;
  // BUG-533 (originality): text left out of the comparison because the
  // reference list's limits were unclear. Pages for PDFs (empty for Word),
  // and where the left-out text starts, as a report anchor.
  pages_not_compared?: number[] | null;
  not_compared_from?: string | null;
  n_claim_support_unassessed?: number;
  reference_list_page?: number | null;
  analysis_coverage?: "complete" | "partial" | "unsupported" | null;
  statistical_notation_unassessed?: boolean | null;
  assessment_scope?: "reference_metadata_only" | "available_text_and_tables" | "available_text_and_reference_metadata" | null;
  n_reference_metadata_attempted?: number | null;
  n_metadata_api_down?: number;
  n_images_unassessed?: number;
  n_image_occurrences_omitted?: number;
  n_equations_unassessed?: number;
  n_recovery_figures_unassessed?: number;
  n_recovery_tables_unassessed?: number;
  // piece_count > 1: touching small PDF image pieces prepared as one image (BUG-532).
  image_coverage_items?: { image_index: number; page: number | null; paragraph: number | null; reason: string; piece_count?: number }[];
  native_math_inventory_state?: NativeMathSourceOut["state"] | null;
  n_native_equations_unassessed?: number | null;
  n_native_equations_unlocated?: number | null;
  native_math_excluded_paragraphs?: number[];
  n_source_candidates_withheld?: number;
  native_math_coverage_items?: { paragraph: number | null; kind: "paragraph" | "table_cell"; n_occurrences: number }[];
}

/** V-077 (D-028): a count, not a judgment. "library" for checks since the
 * Library became separate; "pre_library" for older checks that counted the
 * former automatic archive. */
export interface OriginalityScope {
  literal_unassessed_passages?: number | null;
  library_passage_indexing?: {
    version: "v1";
    partial: boolean;
    unavailable: boolean;
    not_recorded: boolean;
  } | null;
  compared_count: number | null;
  corpus: "library" | "pre_library";
  /** "no_text": no readable text, so no comparison ran at all. */
  not_compared_reason?: "no_text" | "no_comparison_archive" | "source_unresolved" | "reference_boundary_unclear" | "reference_list_unconfirmed" | null;
}

export interface ReportOut extends ReportCommon {
  subject?: {
    basis: "confirmed_assignment_at_check" | "not_recorded";
    /** The group's current saved title. */
    title: string | null;
    member_names: string[];
    /** The title recorded when the check began, only when it differs from `title`. */
    title_at_check?: string | null;
  };
  integrity_modules?: IntegrityModuleOut[];
  check_run_id: number;
  assessment_revision: number | null;
  figure_readings?: FigureReadingOut[] | null;
  historical_semantic_support_unverified?: boolean;
  historical_citation_title_unverified?: boolean;
  historical_native_math_unverified?: boolean;
  // BUG-128: instructor-only -- lets the report deep-link an integrity-
  // check remedy straight into the Dashboard's existing "Run again"
  // (RerunModal) mechanism, which already keys off this id.
  manuscript_id: number;
  manuscript_group_label: string;
  manuscript_original_filename: string | null;
  rubric_title: string;
  results: CriterionResultOut[];
  // How many criteria still need review -- gates the decide action; the
  // server re-checks authoritatively regardless. Instructor-only: BUG-044
  // found this published to anonymous readers for no reason (the public
  // view derives an equivalent count from `results` itself).
  pending_review_count: number;
  // V-041 — the version-comparison line: the same manuscript's most
  // recent OTHER done+reported run, if one exists. Instructor-only:
  // BUG-044 found this published a DIFFERENT, never-shared check run's
  // own score to anyone holding a link for a different one.
  previous_status: "ready" | "conditionally_ready" | "not_ready" | "needs_review" | null;
  previous_composite_score: number | null;
  // BUG-125: empty when every F4/F5 integrity check either fully ran or
  // never applies to this manuscript -- never a fabricated empty state.
  integrity_check_status: IntegrityCheckStatusOut[];
}

export interface AgreementSetAsideOut {
  text: string;
  page_anchor?: string | null;
  role: string;
  /** BUG-639: the chapter it sits in, as titled in the manuscript. */
  chapter?: string | null;
}

/** What the agreement check covered (BUG-617). Coverage only: no verdict
 * counts. A part the run did not record is null, never 0. */
export interface AgreementScopeOut {
  n_objectives?: number | null;
  n_results?: number | null;
  /** Objectives matched to at least one result; null when not recorded. */
  n_objectives_matched?: number | null;
  results_section_identified?: boolean | null;
  n_results_set_aside?: number | null;
  n_results_too_short?: number | null;
  set_aside_by_role: { role: string; count: number }[];
  /** Empty on shared (adviser) copies. */
  set_aside: AgreementSetAsideOut[];
  absence_leads_withheld: boolean;
  /** Pairs the check could not judge; null when the run recorded none of these. */
  n_pairs_skipped?: number | null;
  /** BUG-639: aim-like statements found before the filter; n_objectives is those kept. */
  n_objectives_extracted?: number | null;
  objectives_section_identified?: boolean | null;
  n_objectives_set_aside?: number | null;
  objectives_set_aside_by_role?: { role: string; count: number }[];
  /** Empty on shared (adviser) copies. */
  objectives_set_aside?: AgreementSetAsideOut[];
  n_objectives_kept_despite_role?: number | null;
}

export interface IntegrityModuleOut {
  check_kind: "internal_agreement" | "citation_integrity" | "statistical_forensics" | "originality_reuse";
  state: "completed" | "partial" | "incomplete" | "not_applicable" | "not_recorded";
  /** Selected agreement pairs left unresolved: coverage, not findings. */
  undetermined?: UndeterminedPairsOut | null;
  /** internal_agreement only: what the check covered (BUG-617). Absent for older runs. */
  agreement_scope?: AgreementScopeOut | null;
  /** Why the check covered less than everything, as a recorded code. */
  coverage_reason?: string | null;
}

export interface UndeterminedPairsOut {
  count: number;
  compared_count: number;
  locally_unassessed_count?: number | null;
  pairs: { intent_text: string; intent_anchor: string; outcome_text: string; outcome_anchor: string; reason?: string | null; comparison_method?: "generation" | "phase_guard" | "unknown" }[];
}

/** BUG-044 fix: the public, unauthenticated adviser view's report
 * payload. Deliberately does NOT extend `ReportOut` -- see
 * `ReportCommon`'s own comment for which fields were cut and why. */
/** BUG-676: what one integrity check left out, as the shared link carries it. */
export interface PublicCoverageOut {
  check_kind: "internal_agreement" | "citation_integrity" | "statistical_forensics" | "originality_reuse";
  coverage_reason: string | null;
  n_pages_not_read: number;
  pages_not_read: number[];
  pages_not_compared: number[];
  not_compared_from: string | null;
  n_skipped_service: number;
  n_skipped_capacity: number;
  n_skipped_unreadable: number;
  n_references_unverified: number;
  n_citation_links_unchecked: number;
  n_claims_unchecked: number;
  n_images_unchecked: number;
  n_tables_unchecked: number;
  n_equations_unchecked: number;
}

export interface PublicReportOut extends ReportCommon {
  /** Who recorded the result and when; absent on links made before the panel took over. */
  result_record?: ResultRecordOut | null;
  /** Each applied rubric's points; the panel's mean is what states the pass mark. */
  rubric_sections?: Omit<RubricSection, "rubric_id" | "criteria">[];
  panel_assigned?: number;
  panel_submitted?: number;
  system_reading_note?: string | null;
  integrity_coverage?: PublicCoverageOut[];
  assessment_revision?: number | null;
  subject?: ReportOut["subject"];
  integrity_modules?: IntegrityModuleOut[];
  semantic_support_unverified?: boolean;
  assessment_incomplete?: boolean;
  historical_citation_title_unverified?: boolean;
  historical_native_math_unverified?: boolean;
  check_run_id: number;
  manuscript_group_label: string;
  manuscript_original_filename: string | null;
  rubric_title: string;
  results: PublicCriterionResultOut[];
}

// V-041: shown before confirming a bulk re-run. Each manuscript's own
// most recent DONE run's real measured call count is the estimate --
// null when it has never been checked before (nothing to estimate from).
export interface RerunEstimateItem {
  manuscript_id: number;
  estimated_calls: number | null;
}

export interface RerunEstimateOut {
  items: RerunEstimateItem[];
  total_estimated_calls: number;
  manuscripts_with_no_estimate: number;
}

export type Decision = "approved" | "returned" | "rejected";

export interface DecisionIn {
  decision: Decision;
  note?: string | null;
}

export interface ReopenIn {
  reason: string;
}

export interface AuditLogSummary {
  id: number;
  /** Who did it, by display name, and in which role; null for events with no person behind them. */
  actor_name?: string | null;
  actor_role?: string | null;
  event_type: string;
  check_run_id: number | null;
  /** Direct manuscript attribution, when recorded independently of a check run. */
  manuscript_id?: number | null;
  manuscript_group_label: string | null;
  /** What an account or set event is about, by its current name, or plain
   * words when that record is gone. Null for events reached through a manuscript. */
  subject_label?: string | null;
  prompt_type: string | null;
  prompt_version: string | null;
  agreement_score: number | null;
  // BUG-219: which model actually produced an `llm_*` row, derived
  // server-side from the stored `fake_llm` fact — `null` for every non-LLM
  // event type (the concept doesn't apply), and "unknown" is a real,
  // distinct state (a row written before this field existed) that must
  // never be rendered as "real".
  llm_execution_mode: LLMMode | null;
  created_at: string;
}

export interface AuditCriterionContext {
  check_run_id: number;
  criterion_id: number;
  check_result_id: number;
  criterion_text: string;
  criterion_position: number;
  rubric_id: number;
  rubric_version: number;
  rubric_title: string;
}

export interface AuditLogDetail extends AuditLogSummary {
  /** Producing-format context retrieved separately from the saved payload. */
  criterion_context?: AuditCriterionContext | null;
  /** Server-validated historical selection; raw payload remains separate. */
  group_selection?: Record<string, unknown> | null;
  // Only on the detail view, not AuditLogSummary's list rows -- the list
  // stays deliberately light at volume (BUG-022).
  manuscript_original_filename: string | null;
  input_hash: string | null;
  payload: Record<string, unknown>;
}

export interface PaginatedAuditLog {
  items: AuditLogSummary[];
  total: number;
  page: number;
  page_size: number;
}

export interface EscalatedItemOut {
  assessment_revision?: number | null;
  check_result_id: number;
  criterion_id: number;
  criterion_text: string;
  weight: number;
  agreement: number | null;
  votes: (string | null)[];
  ai_majority_verdict: string | null;
  /** BUG-170: true when `ai_majority_verdict` is a real, agreed-upon vote
   * that still doesn't match any of this criterion's own levels --
   * accepting it always fails server-side, so the panel must not offer it
   * as a live choice, while `ai_majority_verdict` itself stays set so the
   * panel can still honestly report that the passes agreed. Optional here
   * (though the real API always sends it) so hand-written fixtures that
   * predate BUG-170 don't need every one of them updated just to keep
   * compiling -- same convention as `injection_suspected` below. */
  verdict_unrecognized?: boolean;
  support_withheld?: boolean;
  support_status?: "supported" | "unsupported" | "uncertain" | "incomplete" | "not_reviewed" | null;
  reasoning?: string | null;
  evidence?: { quote: string; anchor: string }[];
  reason: string | null;
  /** "low_confidence" = AI graded it and hesitated; "not_graded" = the AI
   * never ran (daily capacity spent or API down); "injection_suspected"
   * (BUG-045) = the vote may show HIGH agreement, but that agreement was
   * produced by both passes reading the same manuscript text containing
   * language addressed at a grader, so it cannot be trusted here -- a
   * fourth, distinct case (V-050's original two, plus this one). */
  review_reason: "low_confidence" | "not_graded" | "injection_suspected" | "support_unconfirmed" | "support_incomplete";
  /** V-068: quotes the model actually returned but that failed containment
   * verification. Never a verified anchor -- rendered under its own
   * "could not verify" label, never inside a verified evidence block. */
  unverified_evidence: string[] | null;
  /** BUG-045/BUG-131: true when the manuscript text matched a pattern for
   * language addressed at a grader/system/AI -- rendered by
   * EscalatedPanel.tsx as a distinct "can't be trusted" summary plus the
   * matched excerpt, instead of a bare "Agreement N/N." line. Optional
   * here (though the real API always sends it) so hand-written fixtures
   * that predate BUG-045 don't need every one of them updated just to
   * keep compiling. */
  injection_suspected?: boolean;
  injection_matched_snippet?: string | null;
  /** V-069 AC4: the criterion's own scale, so the panel can render a level
   * picker instead of Pass/Fail. Null/absent for an ordinary pass/fail
   * criterion, unchanged from before this ticket. */
  levels?: RubricLevel[] | null;
  /** BUG-515: "evidence_not_located" | "evidence_already_used". */
  reason_codes?: string[] | null;
}

export type EscalationResolution =
  | "accept_majority"
  | "mark_pass"
  | "mark_fail"
  | "needs_document"
  | "mark_level";

export interface ResolveEscalationIn {
  resolution: EscalationResolution;
  reason: string;
  // V-069 AC4: required (and only meaningful) when resolution is
  // "mark_level" -- the level's own ordinal, matched server-side against
  // the criterion's own scale.
  level?: number | null;
}

export interface ResolveEscalationOut {
  check_result_id: number;
  outcome: string;
  score: number | null;
  report: ReportOut;
}

// V-072 (F7.4): present only on a passage-level reuse flag. `matched_ref`
// is the same opaque, non-identifying manuscript id every other F7 flag
// already uses (BUG-050/097) -- never a real name or heading.
// `matched_excerpt`/`matched_context_before`/`matched_context_after` are
// bounded, stored text (never a live read of the matched manuscript's
// file -- bounded-excerpt rule, carried from V-058/BUG-050 Branch B).
export interface PassagePairOut {
  literal_overlap?: { normalization: string; word_count: number; own_start: number; own_end: number; matched_start: number; matched_end: number } | null;
  own_excerpt: string;
  own_context_before: string | null;
  own_context_after: string | null;
  matched_ref: number;
  matched_excerpt: string;
  matched_context_before: string | null;
  matched_context_after: string | null;
  context_words_each_side: number;
  similarity: number;
  level: "exact_duplicate" | "high_similarity" | "literal_overlap" | null;
}

// BUG-078: what confirm-source would mark, if the instructor confirms this
// flag's source — a title match isn't a unique identifier the way a
// DOI/ISBN is (two distinct papers can share a normalized title), so the
// frontend needs `kind` to show that collision risk distinctly.
export interface CitationSourceKeyOut {
  kind: "doi" | "isbn" | "title";
  value: string;
}

export interface FlagOut {
  assessment_revision: number | null;
  citation_source_locator?: {
    basis: "saved_reference";
    order_index: number;
    links: { kind: "doi_as_cited" | "url_as_cited"; url: string; text?: string | null }[];
  } | {
    basis: "recorded_source_key";
    order_index: null;
    links: { kind: "doi_recorded_lookup"; url: string }[];
  } | null;
  citation_metadata_review_warning?: "quoted_title_projection_unverified" | null;
  citation_metadata_comparison?: {
    schema_version: string;
    provider: string;
    cited: { doi: string | null; title: string | null; year: number | null; first_author: string | null };
    registered: { doi: string | null; title: string | null; year: number | null; first_author: string | null };
    differing_fields: string[];
    title_status: string;
    unassessed_reason: string | null;
    policy_version: string | null;
    policy_sha256: string | null;
    doi_source_url: string | null;
    provider_record_url: string | null;
  } | null;
  affects_readiness?: boolean;
  readiness_exclusion_reason?: string | null;
  id: number;
  check_result_id: number;
  check_run_id: number;
  manuscript_group_label: string;
  check_kind: string;
  criterion_text: string | null;
  severity: "high" | "med" | "low";
  confidence: number | null;
  evidence_excerpt: string;
  page_anchor: string;
  annotation: string | null;
  /** Every panelist's note on the finding, oldest first. */
  notes?: { author_name: string; action?: string; at: string; text: string }[];
  overridden: boolean;
  override_reason: string | null;
  ai_verdict_summary: string | null;
  ai_reasoning: string | null;
  p_value_comparison?: { reported: string; recalculated: string } | null;
  agreement_pair?: { intent_text: string; intent_anchor: string | null; outcome_text: string; outcome_anchor: string | null } | null;
  // BUG-049: the flag evidence page is exactly where the audit found a
  // fabricated statistical-forensics finding rendered with no disclosure.
  llm_mode: LLMMode;
  // BUG-170: mirrors FlagSummaryOut.is_passage_level -- true only when
  // evidence_excerpt is real, quoted manuscript text (a passage-level
  // reuse flag, or any non-reuse check kind); false for a whole-document/
  // chapter/resubmission reuse flag, where evidence_excerpt is always a
  // system-authored template sentence, never a quote.
  is_passage_level: boolean;
  passage_pair: PassagePairOut | null;
  /** V-077: the matched Library record for an F7 finding, so it can be opened. */
  matched_ref?: number | null;
  /** BUG-674: every Library record the finding matched, in match order. */
  matched_refs?: number[];
  /** BUG-517: the citation a citation-integrity finding is about, as written. */
  cited_text?: string | null;
  cited_authors?: string[] | null;
  cited_year?: string | null;
  /** BUG-518: the instructor confirmed this finding as a real issue (still counted). */
  finding_confirmed?: boolean;
  finding_confirm_note?: string | null;
  finding_confirmed_at?: string | null;
  // BUG-097 (presentation-only remedy, owner ruling 2026-08-24): true only
  // for an F7 flag produced on the account's first-ever manuscript upload.
  // Never changes `severity`.
  first_upload_context: boolean;
  // BUG-153: true only for a whole-document/chapter F7 flag that could
  // not be evidenced with even one real supporting passage -- the backend
  // downgrades such a flag from high to med severity rather than leave it
  // forcing Not Ready on evidence nobody can check, but the wording stays
  // the same either way. Not currently rendered distinctly by any screen
  // (considered and declined for this ticket -- a dedicated disclosure
  // needs a design review spec, same as BUG-097's first-upload banner
  // got); declared here so the API contract is complete and a future
  // screen can use it without a backend change.
  evidence_unavailable: boolean;
  // BUG-078: present only for a citation flag with a real DOI/ISBN/title
  // to key a confirmation on — gates the "Confirm this source" button vs.
  // the "nothing to confirm" explanation.
  citation_source_key: CitationSourceKeyOut | null;
  // True only when THIS flag was resolved via "Confirm this source"
  // rather than an ordinary override — always false while `overridden` is
  // false. Distinguishes the two terminal banners.
  confirmed_citation_source: boolean;
  // V-105: present only for a statistics finding whose checked values can
  // be corrected and rechecked. Optional so older responses still read.
  stat_values?: StatValuesOut | null;
}

export interface OverrideFlagOut extends FlagOut {
  report: ReportOut;
}

export interface ConfirmCitationSourceOut extends FlagOut {
  report: ReportOut;
}

/** BUG-033: the report's own flags list — a deliberately smaller field
 * set than FlagOut (see backend/app/report/schemas.py's own docstring
 * for why: a summary row's job is "enough to decide whether to click,"
 * not "enough to skip clicking"). */
export interface FlagSummaryOut {
  /** The finding's one number and title, the same on every screen. */
  ordinal?: number;
  title?: string | null;
  citation_metadata_review_warning?: "quoted_title_projection_unverified" | null;
  affects_readiness?: boolean;
  readiness_exclusion_reason?: string | null;
  id: number;
  check_kind: string;
  severity: "high" | "med" | "low";
  criterion_text: string | null;
  evidence_excerpt: string;
  page_anchor: string;
  overridden: boolean;
  // V-072 (F7.4): distinguishes a passage-level reuse flag from today's
  // whole-document/chapter-level ones (same check_kind).
  is_passage_level: boolean;
  // BUG-097: mirrors FlagOut's own field.
  first_upload_context: boolean;
  // BUG-078: mirrors FlagOut's own field -- lets the panel distinguish a
  // confirmed citation source from an ordinary override instead of
  // showing the same "Overridden" pill for both.
  confirmed_citation_source: boolean;
  // V-071 AC9: `detail["kind"]` -- see backend FlagSummaryOut's own
  // docstring. Mapped to a short problem label via
  // `frontend/src/domain/problemLabel.ts`; null/unmapped renders nothing.
  problem_kind: string | null;
  // BUG-141: opaque archive id used to group one F7 finding across multiple
  // manuscript locations. Optional for rolling-deploy responses from an older
  // backend; never a private group label or student identity.
  matched_ref?: number | null;
  /** BUG-674: every Library record the finding matched, in match order. */
  matched_refs?: number[];
  /** BUG-517: the citation a citation-integrity finding is about, as written. */
  cited_text?: string | null;
  cited_authors?: string[] | null;
  cited_year?: string | null;
  /** BUG-518: the instructor confirmed this finding as a real issue (still counted). */
  finding_confirmed?: boolean;
}

// V-065: what the manuscript viewer's document pane can actually do with
// one flag's anchor -- never more than `app.ingest.regions.recover_region`
// measured it can recover (real 47-page manuscript, 2026-08-19). "kind"
// drives which affordance renders; every other field is null unless that
// kind uses it.
export type AnchorRegionKind =
  | "page_bbox"
  | "page_only"
  | "reference_list"
  | "reference_position"
  | "section"
  | "whole_document"
  | "paragraph_only"
  | "unavailable";

export interface FlagRegionOut {
  flag_id: number;
  kind: AnchorRegionKind;
  page: number | null;
  end_page: number | null;
  bbox: [number, number, number, number] | null;
  all_bboxes: [number, number, number, number][];
  paragraph: number | null;
  index: number | null;
}

export interface ManuscriptViewerOut {
  manuscript_id: number;
  original_filename: string | null;
  source_format: "pdf" | "docx" | "unknown";
  available: boolean;
  unavailable_reason: string | null;
  purged_at: string | null;
  page_count: number | null;
  regions: FlagRegionOut[];
}

// V-065 AC1 (DOCX gap): the reconstructed-text pane's actual content.
// `paragraph` matches a FlagRegionOut's own `paragraph` field verbatim --
// both are `TextBlock.paragraph` (app/ingest/schemas.py), the 0-based
// body-item ordinal `¶N` anchors already carry.
export interface DocumentParagraphOut {
  paragraph: number;
  text: string;
  heading_level: number | null;
}

export interface DocumentParagraphsOut {
  paragraphs: DocumentParagraphOut[];
  tables?: DocumentTableOut[];
  images?: DocumentImageOut[];
  omitted_image_occurrences?: number;
  native_math?: NativeMathSourceOut | null;
}

export interface NativeMathSourcePieceOut {
  kind: "text" | "native_math";
  text: string | null;
  occurrence: number | null;
}

export interface NativeMathSourceContainerOut {
  paragraph: number | null;
  kind: "paragraph" | "table_cell";
  pieces: NativeMathSourcePieceOut[];
}

export interface NativeMathSourceOut {
  state: "complete" | "not_recorded" | "unavailable" | "not_applicable";
  scope: "main_document_body";
  occurrence_count: number | null;
  containers: NativeMathSourceContainerOut[];
}

export interface DocumentTableOut {
  paragraph: number;
  rows: string[][];
  native_cells?: { display_coordinates: [number, number][]; pieces: NativeMathSourcePieceOut[] }[];
}

export interface DocumentImageOut {
  image_index: number;
  paragraph: number;
  available: boolean;
  source_alt_text: string | null;
  width_px: number | null;
  height_px: number | null;
  unavailable_reason: string | null;
  figure_reading?: FigureReadingOut | null;
}

export interface FigureReadingOut {
  image_index: number;
  status: "not_selected" | "unavailable" | "needs_review" | "available";
  reason: string;
  source_anchor: string | null;
  source_caption: string | null;
  caption_anchor: string | null;
  source_binding: Record<string, unknown>;
  kind: string | null;
  visible_content: string | null;
  visible_labels: string[];
  limitations: string[];
  support_reason: string | null;
  schema_version: string;
}

// V-072 (F7.4), design review spec §4.2/§4.3: a passage match the DEFAULT
// policy excludes from scoring (own or matched side falls inside the
// reference list or a detected block quote) -- revealed only when the
// instructor turns on the matching exploration toggle. Never a real
// `Flag` -- `id` is a request-scoped string, `own_region.flag_id` is a
// synthetic negative int, neither can be confused with a real Flag.id.
export interface ExcludedReuseMatchOut {
  literal_overlap?: PassagePairOut["literal_overlap"];
  id: string;
  own_excerpt: string;
  own_context_before: string | null;
  own_context_after: string | null;
  own_region: FlagRegionOut;
  matched_ref: number;
  matched_excerpt: string;
  matched_context_before: string | null;
  matched_context_after: string | null;
  context_words_each_side: number;
  similarity: number;
  level: "exact_duplicate" | "high_similarity" | "literal_overlap";
  excluded_reason: ("reference_list" | "block_quote")[];
}

export interface ReuseMatchesOut {
  literal_retrieval?: { method: string; unassessed: { passage_index: number; reason: string }[] } | null;
  passage_archive_size_n: number;
  matches: ExcludedReuseMatchOut[];
  n_source_candidates_withheld?: number;
}

/** Configured local budget, including any historical aliases. */
export interface ModelQuotaStatus {
  budget_aliases?: string[];
  recorded_budget_debits?: number;
  historical_budget_debits?: number;
  model: string;
  calls_used: number;
  daily_limit: number;
  calls_remaining: number;
  cache_hits_today: number;
  rpm_limit: number;
  vision: boolean;
  exhausted: boolean;
}

export interface LegacyModelBudget {
  model: string;
  recorded_budget_debits: number;
  cache_hits_today: number;
  budget_model: string | null;
}

export interface QuotaStatus {
  /** Client selection only; configured does not establish provider access. */
  key_state?: "configured" | "unavailable" | "not_checked";
  recorded_budget_debits?: number;
  legacy_models?: LegacyModelBudget[];
  mode: "fake" | "live";
  /** V-052 (BYOK): "own" only when this instructor has their own Gemini
   * key configured and this status reflects THEIR island; "shared"
   * otherwise (including fake mode, which spends no real key of either
   * kind). */
  key_source: "own" | "shared";
  quota_day: string;
  /** Aggregated across the whole model pool. */
  calls_used: number;
  daily_limit: number;
  calls_remaining: number;
  cache_hits_today: number;
  cache_hit_rate: number | null;
  reset_at: string;
  rpm_limit: number;
  models?: ModelQuotaStatus[];
}

// V-078: the stored files page reads `GET /archive` -- the requester's own
// Manuscripts uploads, including failed ones removed from the desk. No
// verdict, score or report content; only a link to the newest check.
export interface StoredFileOut {
  manuscript_id: number;
  group_label: string;
  original_filename: string | null;
  created_at: string;
  ingest_status: string;
  dismissed_at: string | null;
  latest_check_run_status: CheckRunStatus | null;
  latest_check_run_id: number | null;
  latest_done_check_run_id: number | null;
  has_archive: boolean;
  has_stored_file: boolean;
  in_library: boolean;
  purged_at: string | null;
}

export interface PaginatedStoredFiles {
  items: StoredFileOut[];
  total: number;
  page: number;
  page_size: number;
}

export interface SourceAvailabilityOut {
  manuscript_id: number;
  state: "found" | "missing" | "unverified" | "deleted" | "not_recorded";
  basis: "local_metadata" | "object_metadata" | null;
  checked_at: string;
  purged_at: string | null;
}

// V-042: deletes one manuscript's stored file and extracted text
// (`DELETE /archive/{id}`); V-078's stored files page is its only caller.
export interface PurgeOut {
  manuscript_id: number;
  purged_at: string;
}

// V-077 (D-028): the Library is a standalone collection of manuscripts and
// the only originality corpus. No field here carries a verdict, score,
// flag, or report link.
export type LibraryEntryStatus =
  | "processing"
  | "needs_decision"
  | "active"
  | "failed"
  | "removed";

export type LibraryEntrySource = "library_submission" | "legacy_check_upload";

/** The requester's OWN Library record a submission duplicates or may
 * duplicate. Never another account's (BUG-234). */
export interface LibraryDuplicateRefOut {
  manuscript_id: number;
  label: string;
  original_filename: string | null;
  added_at: string | null;
}

export interface PassageIndexing {
  state: "complete" | "partial" | "unavailable" | "not_recorded";
  passages_found: number | null;
  passages_indexed: number | null;
}

export interface LibraryItemOut {
  passage_indexing?: PassageIndexing | null;
  manuscript_id: number;
  is_own: boolean;
  /** Own: title, team name, filename, or record label. Foreign: always
   * "Library record #id". */
  label: string;
  title: string | null;
  team_name: string | null;
  authors: string[];
  program: string | null;
  school_year: string | null;
  original_filename: string | null;
  status: LibraryEntryStatus;
  /** Null for another instructor's record. */
  source: LibraryEntrySource | null;
  added_at: string | null;
  created_at: string;
  /** Own only: fields read from the title page and not edited since. */
  proposed_fields: string[];
  possible_duplicate_of: LibraryDuplicateRefOut | null;
  failure_detail: string | null;
  /** Own only: a processing entry whose request died mid-way; removable. */
  stalled?: boolean;
}

export interface PaginatedLibrary {
  items: LibraryItemOut[];
  total: number;
  page: number;
  page_size: number;
}

export type LibrarySubmissionOutcome =
  | "added"
  | "exact_duplicate"
  | "possible_duplicate"
  | "failed";

export interface LibrarySubmissionOut {
  outcome: LibrarySubmissionOutcome;
  item: LibraryItemOut | null;
  duplicate_of: LibraryDuplicateRefOut | null;
  message: string;
}

export interface LibraryEntryUpdate {
  title?: string | null;
  team_name?: string | null;
  authors?: string[] | null;
  program?: string | null;
  school_year?: string | null;
}

export interface LibraryEntryStateOut {
  passage_indexing?: PassageIndexing | null;
  manuscript_id: number;
  status: LibraryEntryStatus;
  added_at: string | null;
  removed_at: string | null;
  file_deleted: boolean;
}

export interface LibraryChapterExcerptOut {
  chapter_index: number;
  title: string;
  excerpt: string | null;
  context_before: string | null;
  context_after: string | null;
}

// The bounded, cross-tenant-safe detail view (Q2's ruling) -- never the
// full document, always available regardless of ownership.
export interface LibraryExcerptOut {
  manuscript_id: number;
  chapters: LibraryChapterExcerptOut[];
  total_chapters: number;
  limitations: string;
  purged_at: string | null;
}

// V-042 (screen 4u) — read-only transparency: scoring/escalation
// thresholds (F8.9 isn't built yet, so `editable` is always false today)
// and which prompt/model versions actually ran, sourced live from the
// audit log (never a static/hardcoded version table).
export interface ThresholdsOut {
  ready_min_score: number;
  not_ready_max_score: number;
  escalation_agreement_threshold: number;
  editable: boolean;
}

export interface PromptVersionOut {
  requested_model?: string;
  model_version?: string | null;
  response_source?: "test" | "cache" | "generation" | "unknown";
  prompt_type: string;
  prompt_version: string;
  model: string;
  observed_at: string;
}

/** V-052 (BYOK). Never the key itself, encrypted or not. */
export interface ApiKeyStatusOut {
  byok_available: boolean;
  has_own_api_key: boolean;
}

export interface SettingsOut {
  thresholds: ThresholdsOut;
  prompt_versions: PromptVersionOut[];
  api_key: ApiKeyStatusOut;
}

export interface SetApiKeyIn {
  api_key: string;
}

export interface ChangePasswordIn {
  current_password: string;
  new_password: string;
}

// V-040 (screens 4k-4l) — read-only, tokenized report sharing (F8.7).
// No adviser accounts; the token itself is the credential.
export interface CreateShareLinkIn {
  expires_at: string | null;
}

export interface ShareLinkOut {
  token: string;
  check_run_id: number;
  created_at: string;
  expires_at: string | null;
}

// The public, unauthenticated adviser view's payload. BUG-044: used to
// be typed as ReportOut itself ("safe by never being reachable through
// this route" turned out false the moment a shared component read a
// field that route's data actually carried) -- now PublicReportOut, an
// independently-typed, deliberately smaller shape.
export interface SharedReportOut {
  report: PublicReportOut;
  flags: FlagSummaryOut[];
  finding_details?: PublicFindingDetailOut[];
  detail_snapshot?: "current" | "not_recorded" | "stale";
}

export interface PublicFindingDetailOut {
  id: number;
  ai_verdict_summary: string | null;
  ai_reasoning: string | null;
  agreement_pair?: FlagOut["agreement_pair"];
  passage_pair?: FlagOut["passage_pair"];
  p_value_comparison?: FlagOut["p_value_comparison"];
  citation_metadata_comparison?: FlagOut["citation_metadata_comparison"];
  citation_source_locator?: FlagOut["citation_source_locator"];
  citation_metadata_review_warning?: FlagOut["citation_metadata_review_warning"];
}

// ---------------------------------------------------------------------------
// V-108: several rubrics per check, rubric kind and pass mark, criterion
// scope, Student Outcome sets and tags, the per-rubric report sections and
// the outcome roll-up (backend V-099, V-101, V-102). Fields on existing
// shapes are added by interface merging so this block stays in one place.
// ---------------------------------------------------------------------------

export type RubricKind = "general" | "student_outcome";
export type CriterionScope = "paper" | "presentation";
export type RubricRole = "counts" | "reported_only";

/** A criterion's Student Outcome tag, as returned on a rubric's criteria. */
export interface CriterionOutcomeTag {
  id: number;
  code: string;
  title: string;
  so_set_id: number;
}

/** A criterion of the version before whose tags were not copied. `reason`:
 * "no_match", "ambiguous" or "outcome_not_allowed". */
export interface TagNotCarried {
  criterion_id: number;
  text: string;
  reason: string;
}

export interface TagCarryReport {
  from_rubric_id: number;
  from_version: number;
  carried_count: number;
  not_carried_count: number;
  not_carried: TagNotCarried[];
}

export interface Criterion {
  scope?: CriterionScope;
  student_outcomes?: CriterionOutcomeTag[];
}

export interface RubricLevel {
  /** "instructor" for a scale written or restructured by hand on the
   * criteria screen. It is the instructor's own, not traced to the document. */
  origin?: "instructor";
}

/** The rubric's points as the report and the score sheets total them. */
export interface RubricPointsSummary {
  panel_max_points: number;
  paper_max_points: number;
  presentation_max_points: number;
  pass_points_panel: number | null;
  pass_points_paper: number | null;
  /** One plain sentence saying which total is which. */
  note: string | null;
}

export interface Rubric {
  points_summary?: RubricPointsSummary | null;
  program?: string | null;
  /** The programs this rubric is offered for; empty means every program. */
  program_ids?: number[];
  programs?: string[];
  kind?: RubricKind;
  /** This rubric's own pass mark; null when the configured default applies. */
  pass_mark?: number | null;
  /** The pass mark reports use: the rubric's own, or the default. */
  effective_pass_mark?: number;
  tag_carry_report?: TagCarryReport | null;
}

export interface OutcomeTagsUpdateIn {
  criteria: { criterion_id: number; so_outcome_ids: number[] }[];
}

export interface StudentOutcome {
  id: number;
  code: string;
  title: string;
  description: string | null;
  position: number;
  tagged_criteria_count: number;
}

export interface StudentOutcomeSet {
  id: number;
  title: string;
  /** Deprecated: the first of `program_ids`. */
  program_id: number | null;
  program: string | null;
  /** The programs the set is for; empty means every program. */
  program_ids: number[];
  programs: string[];
  created_at: string;
  updated_at: string;
  outcomes: StudentOutcome[];
}

export interface StudentOutcomeSetSummary {
  id: number;
  title: string;
  /** Deprecated: the first of `program_ids`. */
  program_id: number | null;
  program: string | null;
  /** The programs the set is for; empty means every program. */
  program_ids: number[];
  programs: string[];
  created_at: string;
  updated_at: string;
  outcome_count: number;
  tagged_criteria_count: number;
}

export interface PaginatedStudentOutcomeSets {
  items: StudentOutcomeSetSummary[];
  total: number;
  page: number;
  page_size: number;
}

export interface StudentOutcomeIn {
  id?: number | null;
  code: string;
  title: string;
  description?: string | null;
}

export interface OutcomesReplaceOut {
  so_set: StudentOutcomeSet;
  removed_outcome_ids: number[];
  removed_tag_count: number;
}

export interface StudentOutcomeSetDeleteOut {
  deleted_so_set_id: number;
  removed_tag_count: number;
}

/** One problem in a refused outcome list or import (422 invalid_student_outcomes). */
export interface StudentOutcomeRowError {
  row: number | null;
  field: string | null;
  message: string;
}

export interface OutcomeTagsRefreshOut {
  check_run_id: number;
  rows_before: number;
  rows_after: number;
  refreshed_at: string;
  after_decision: boolean;
}

export interface CheckRunRubric {
  id: number;
  title: string;
  kind: string;
  position: number;
  counts_toward_readiness: boolean;
}

export interface CheckRun {
  rubrics?: CheckRunRubric[];
}

export interface CreateCheckRunIn {
  manuscript_id: number;
  rubric_id?: number;
  rubric_ids?: number[];
  rubric_roles?: Record<number, RubricRole>;
}

export interface ManuscriptListItem {
  latest_done_rubric_ids?: number[];
  latest_done_rubric_family_ids?: string[];
  latest_done_rubric_roles?: Record<string, RubricRole>;
}

export interface RerunEstimateItem {
  estimate_basis?: "measured" | "modelled";
  integrity_checks_included?: boolean;
  predicted_calls_typical?: number;
  predicted_calls_worst_case?: number;
}

export interface RubricCallEstimate {
  rubric_id: number;
  title: string;
  ai_graded_criteria: number;
  presentation_criteria: number;
  counts_toward_readiness: boolean;
  predicted_grading_calls: number;
  predicted_grading_calls_worst_case: number;
}

export interface RerunEstimateOut {
  rubrics?: RubricCallEstimate[];
  predicted_calls_typical?: number;
  predicted_calls?: number;
  predicted_calls_worst_case?: number;
  integrity_checks_included?: boolean;
  manuscripts_without_integrity_calls?: number;
  /** Calls set aside for reading images at upload: non-zero only when no
   * manuscript is named or a named one is still being prepared. */
  upload_image_calls_allowance?: number;
  upload_image_calls_allowance_worst_case?: number;
  /** Null when today's remaining calls could not be read. */
  calls_remaining?: number | null;
  daily_limit?: number | null;
  /** Whether the worst case fits what is left today; null when unknown. */
  fits_remaining_quota?: boolean | null;
  fits_typical?: boolean | null;
}

/** V-102: why the automatic grading proposed this level and what the next
 * level asks for. Instructor rows only; never a decision. */
export interface AiSuggestion {
  level_rationale: string | null;
  next_level_gap: string | null;
  raise_actions: string[];
  for_level: string;
  label: string;
  /** True when it explains a level other than the recorded grade. */
  proposed_only: boolean;
}

export interface CriterionResultOut {
  ai_suggestion?: AiSuggestion | null;
}

/** "panel" and "waiting" are what the server sends now (the panel's score
 * sheets decide the points); "recorded" and "automatic" stay readable for
 * results saved before the panel took over. */
export type RatingBasis = "recorded" | "automatic" | "panel" | "waiting";

/** Where a rubric's panel points stand against its pass mark. */
export type PanelState = "met" | "below" | "waiting";

/** What the panel's score sheets say about one rubric. */
export interface PanelSectionReading {
  panel_points?: number | null;
  panel_max_points?: number | null;
  panel_sheets?: number;
  panel_assigned?: number;
  panel_state?: PanelState;
}

/** The result recorded for a check and by whom; the group's chair records it. */
export interface ResultRecordOut {
  decision: Decision;
  note: string | null;
  recorded_by_name: string | null;
  recorded_by_role: "panel_chair" | "instructor" | null;
  recorded_at: string | null;
  /** Panel members whose sheet was not submitted when it was recorded; null before that was kept. */
  missing_sheets: string[] | null;
  /** How many sheets were missing; all a public share link carries of them. */
  missing_sheet_count?: number | null;
}

export type FindingHistoryAction = "dismissed" | "confirmed" | "source_confirmed" | "reopened" | "values_corrected" | "annotated" | "restored";

/** One step in a finding's history (GET /flags/{id}/history). */
export interface FindingHistoryItemOut {
  action: FindingHistoryAction;
  actor_name: string;
  actor_role: "panelist" | "instructor";
  at: string;
  note: string | null;
}

export interface FindingHistoryOut {
  flag_id: number;
  items: FindingHistoryItemOut[];
}

/** One applied rubric's own points and pass mark. Never the readiness band. */
export interface RubricSection extends PanelSectionReading {
  rubric_id: number;
  /** The system's own reading of the points, always a suggestion. `achieved_points` is only a person's recorded points. */
  suggested_points?: number | null;
  suggestion_label?: string | null;
  title: string;
  kind: RubricKind;
  position: number;
  counts_toward_readiness: boolean;
  achieved_points: number | null;
  max_points: number | null;
  rating_percent: number | null;
  rating_basis: RatingBasis | null;
  rating_basis_label: string | null;
  pass_mark: number;
  /** Stated only for recorded points with every levelled criterion decided. */
  meets_pass_mark: boolean | null;
  /** What automatic points would give. Only ever shown as a suggestion. */
  provisional_meets_pass_mark?: boolean | null;
  /** Levelled paper criteria with a level; `n_confirmed` of them a person stands behind, the rest are proposed. */
  n_decided: number;
  n_confirmed?: number;
  n_levelled: number;
  pending_presentation_points: number;
  n_presentation_criteria: number;
  is_current: boolean;
  needs_review: boolean;
  criteria: CriterionResultOut[];
}

export interface OutcomeContributingRubric {
  position: number;
  title: string;
  counts_toward_readiness: boolean;
}

export interface OutcomeRollupRow {
  so_set_id: number;
  so_set_title: string;
  outcome_id: number | null;
  code: string;
  title: string;
  achieved_points: number | null;
  max_points: number | null;
  rating_percent: number | null;
  rating_percent_label: string;
  rating_basis: RatingBasis | null;
  rating_basis_label: string | null;
  n_criteria: number;
  n_shared_criteria: number;
  /** Levelled paper criteria with a level; `n_confirmed` of them a person stands behind, the rest are proposed. */
  n_decided: number;
  n_confirmed?: number;
  n_levelled: number;
  contributing_rubrics: OutcomeContributingRubric[];
  reported_only_note: string | null;
  pending_presentation_points: number;
}

export interface ReportOut {
  rubric_sections?: RubricSection[];
  /** The result as recorded, with who recorded it. Null until one is. */
  result_record?: ResultRecordOut | null;
  /** Panel members on the panel now, and how many of them submitted a sheet. */
  panel_assigned?: number;
  panel_submitted?: number;
  /** The readiness band is the system's suggestion; this sentence says so. */
  system_reading_note?: string | null;
  /** Which rubrics the band rests on, as one sentence. Null for one rubric. */
  readiness_basis?: string | null;
  so_rollup?: OutcomeRollupRow[];
  so_untagged_criteria?: number;
  so_rollup_note?: string | null;
  so_tags_refreshed_at?: string | null;
  so_tags_refreshed_note?: string | null;
}

// V-110: the Overview's originality and reuse data (GET /stats/originality,
// V-106) and the statistics correction (POST /flags/{id}/correct-values,
// V-105). Bands and counts only; the API exposes no similarity share.
export type OriginalityBand = "none" | "low" | "medium" | "high" | "not_compared";

export type OriginalitySort = "most_matched" | "fewest_matched" | "most_open" | "group_asc" | "newest";

/** GET /stats: dashboard counts, narrowed to one program when `program` is sent. */
export interface DashboardStats {
  manuscripts_checked: number;
  ready_count: number;
  conditionally_ready_count: number;
  not_ready_count: number;
  needs_review_count: number;
  escalations_awaiting_review: number;
  escalation_rate: number | null;
  escalation_budget: number;
  system_underperforming: boolean;
  // V-038: how many of the checked manuscripts above have a real
  // recorded decision.
  decided_count: number;
  complete_queue_count: number;
  // BUG-211: the real ready-to-decide count (latest run done, zero
  // unresolved escalations, no decision yet) -- NOT derivable from the
  // band counts above, which is what this screen used to attempt.
  ready_to_decide_count: number;
  // BUG-212: real counts for the "Needs you"/"In progress" tab badges,
  // mirroring `list_manuscripts`'s own `needs_attention`/`checking`
  // predicates -- without these the badges had nothing to fall back on
  // whenever that tab wasn't the currently selected one.
  needs_attention_count: number;
  checking_count: number;
  not_checked_count: number;
  /** The program the counts were narrowed to, as sent; null for all. */
  program?: string | null;
  /** Finished checks per week, oldest first. */
  weekly_finished_checks?: WeeklyFinishedChecks[];
  /** Where each latest finished check stands with its panel. */
  panel_progress?: PanelProgress;
}

/** The three counts add up to `manuscripts_checked`. */
export interface PanelProgress {
  /** Checked manuscripts whose group has a panel but no chair; with `no_panel` they make up `no_panel_or_chair`. */
  panel_without_chair?: number;
  no_panel?: number;
  with_panel: number;
  result_recorded: number;
  no_panel_or_chair: number;
}

export interface WeeklyFinishedChecks {
  /** The Monday the week starts on (YYYY-MM-DD). */
  week_start: string;
  finished_checks: number;
}

/** One active rubric across each manuscript's latest finished check (D-038).
 * Met and not met are stated only on points a person stands behind. */
export interface RubricPassCounts {
  rubric_family_id: string;
  title: string;
  kind: RubricKind;
  pass_mark: number;
  checks: number;
  met: number;
  not_met: number;
  not_stated: number;
  /** Checks with no submitted panel sheet yet; the same number as `not_stated`. */
  waiting_for_panel?: number;
  no_points_scale: number;
}

/** GET /stats/rubrics. */
export interface RubricPassOverview {
  program: string | null;
  rubrics: RubricPassCounts[];
}

export interface OriginalityReasonCount {
  reason: string;
  label: string;
  count: number;
}

export interface OriginalityReasonCounts {
  total: number;
  reasons: OriginalityReasonCount[];
}

export interface ReuseFindingCounts {
  total: number;
  open: number;
  confirmed: number;
  set_aside: number;
}

export interface ReuseLevelRef {
  level: string;
  label: string;
}

export interface ReuseLevelCounts extends ReuseLevelRef, ReuseFindingCounts {}

export interface LibraryRecordRefOut {
  manuscript_id: number;
  label: string;
  is_own: boolean;
  in_library: boolean;
}

export interface OriginalitySummary {
  manuscripts_checked: number;
  compared: number;
  partly_compared: OriginalityReasonCounts;
  nothing_to_compare: OriginalityReasonCounts;
  manuscripts_with_open_findings: number;
  findings: ReuseFindingCounts;
  findings_by_level: ReuseLevelCounts[];
  library: {
    records_now: number;
    compared_against_min: number | null;
    compared_against_max: number | null;
  };
}

export interface OriginalityBandCount {
  band: OriginalityBand;
  label: string;
  min_passages: number | null;
  max_passages: number | null;
  manuscripts: number;
}

export interface OriginalityProgramCount {
  program: string | null;
  manuscripts_checked: number;
  manuscripts_with_open_findings: number;
}

export interface MatchedRecordCount {
  record: LibraryRecordRefOut;
  findings: number;
}

export interface TopMatchedRecord extends MatchedRecordCount {
  manuscripts: number;
}

export interface OriginalityManuscriptRow {
  manuscript_id: number;
  check_run_id: number;
  group_label: string;
  title: string | null;
  original_filename: string | null;
  program: string | null;
  band: OriginalityBand;
  band_label: string;
  matched_passage_count: number;
  open_reuse_findings: number;
  confirmed_reuse_findings: number;
  set_aside_reuse_findings: number;
  highest_level: ReuseLevelRef | null;
  top_matched_records: MatchedRecordCount[];
}

export interface OriginalityOverview {
  summary: OriginalitySummary;
  not_included: OriginalityReasonCounts;
  distribution: OriginalityBandCount[];
  by_program: OriginalityProgramCount[];
  top_matched_records: TopMatchedRecord[];
  manuscripts: {
    items: OriginalityManuscriptRow[];
    total: number;
    page: number;
    page_size: number;
  };
}

export interface StatValueField {
  key: string;
  label: string;
  /** As read from the manuscript; a correction never replaces it. */
  value: number;
  value_type: "integer" | "number";
  minimum: number;
  maximum: number;
  /** The minimum itself is not allowed (degrees of freedom above 0). */
  exclusive_minimum?: boolean;
}

export type StatRecheckState = "consistent" | "still_inconsistent" | "not_rechecked" | "original_restored";

export interface StatRecheckOut {
  state: StatRecheckState;
  kind: string | null;
  summary: string;
  arithmetic: Record<string, number | string | boolean | null>;
  set_aside?: boolean;
  reopened?: boolean;
  severity_note?: string | null;
}

export interface StatCorrectionOut {
  id: number;
  values: Record<string, number>;
  result: StatRecheckOut;
  note: string | null;
  created_at: string;
}

export interface StatValuesOut {
  kind: string;
  fields: StatValueField[];
  correction_count: number;
  latest_correction: StatCorrectionOut | null;
}

export interface CorrectStatValuesIn {
  expected_revision: number;
  /** Every value of the finding, changed or not. */
  values: Record<string, number>;
  note: string | null;
}

export interface CorrectStatValuesOut extends FlagOut {
  report: ReportOut;
}

// V-109: panelist accounts and invites (V-100), panel assignment, score
// sheets and comparison (V-103), comments pinned to the manuscript (V-104).
// Points are numbers on each rubric's own scale (D-038); nothing here is a
// readiness band or a percentage.
export type AccountRole = "instructor" | "panelist";

export interface Instructor {
  /** Which screens the account may use. Older servers leave it out: read as instructor. */
  role?: AccountRole;
}

export type InviteState = "pending" | "accepted" | "expired" | "revoked";

export interface PanelistOut {
  id: number;
  email: string;
  display_name: string;
  created_at: string;
  deactivated_at: string | null;
  has_password: boolean;
  invite_state: InviteState;
  invite_expires_at: string | null;
}

/** The one response that carries the link. It is never stored or read again. */
export interface PanelistInviteOut {
  panelist: PanelistOut;
  invite_url: string;
  invite_expires_at: string;
}

export interface PaginatedPanelists {
  items: PanelistOut[];
  total: number;
  page: number;
  page_size: number;
}

export interface PanelistCreateIn {
  display_name: string;
  email: string;
}

export interface InvitePreviewOut {
  display_name: string;
  email: string;
  expires_at: string;
}

export interface InviteAcceptIn {
  password: string;
}

export type SheetStatus = "draft" | "submitted" | "reopened";
/** "not_started": the panelist has not opened the sheet yet. */
export type SheetState = "not_started" | SheetStatus;

export interface PanelMemberOut {
  panelist_id: number;
  display_name: string;
  email: string;
  deactivated_at: string | null;
  assigned_at: string;
  is_chair?: boolean;
}

export interface GroupPanelOut {
  group_id: number;
  group_name: string;
  panelists: PanelMemberOut[];
  /** Null when no chair is named. */
  chair_id?: number | null;
}

export interface GroupPanelIn {
  panelist_ids: number[];
}

export interface OverviewSheetOut {
  panelist_id: number;
  state: SheetState;
}

export interface OverviewCheckOut {
  check_run_id: number;
  finished_at: string | null;
  sheets: OverviewSheetOut[];
  /** The chair's recorded result for this check, or null while none is. */
  result?: ResultRecordOut | null;
}

export interface OverviewPanelistOut {
  panelist_id: number;
  display_name: string;
  deactivated_at: string | null;
  is_chair?: boolean;
}

export interface OverviewGroupOut {
  group_id: number;
  group_name: string;
  panelists: OverviewPanelistOut[];
  chair_id?: number | null;
  latest_check: OverviewCheckOut | null;
}

export interface PaginatedPanelOverview {
  items: OverviewGroupOut[];
  total: number;
  page: number;
  page_size: number;
}

export interface HomeCheckOut {
  check_run_id: number;
  manuscript_original_filename: string | null;
  finished_at: string | null;
  sheet_state: SheetState;
}

export interface HomeGroupOut {
  group_id: number;
  group_name: string;
  group_title: string | null;
  checks: HomeCheckOut[];
  total_checks: number;
}

export interface PanelHomeOut {
  items: HomeGroupOut[];
  total: number;
  page: number;
  page_size: number;
  to_score: number;
  submitted: number;
}

/** The stored grading explanation copied onto a sheet row as it was saved. */
export interface SheetAiSuggestionSnapshot {
  level_rationale?: string | null;
  next_level_gap?: string | null;
  raise_actions?: string[];
  for_level?: string;
  label?: string;
}

export interface SheetAiSnapshot {
  reasoning?: string | null;
  evidence?: EvidenceItem[];
  level?: { name: string; ordinal: number; points: number; descriptor: string };
  grading_reasoning?: string;
  ai_suggestion?: SheetAiSuggestionSnapshot;
  /** Present on an unsure proposal only. */
  confidence?: "unsure";
  /** Why an unsure proposal deserves extra care: text in the manuscript addressed to a grader. */
  unsure_reason?: "injection_suspected";
}

export interface SheetEntryOut {
  criterion_id: number;
  text: string;
  scope: "paper" | "presentation";
  levels: RubricLevel[];
  max_points: number;
  ai_level_name: string | null;
  ai_points: number | null;
  /** "decided": pre-filled, covered by accept-all. "unsure": the system left the criterion for a person; shown for reference only, never pre-filled or accepted in bulk. Null with no proposal. */
  ai_confidence?: ProposalConfidence | null;
  ai_snapshot: SheetAiSnapshot | null;
  level_name: string | null;
  points: number | null;
  override_reason: string | null;
  confirmed: boolean;
  confirmed_at: string | null;
  overrides_suggestion: boolean;
  updated_at: string;
}

export interface SheetSectionOut {
  rubric_id: number;
  title: string;
  position: number;
  pass_mark: number;
  max_points: number;
  total_points: number;
  n_empty: number;
  n_unconfirmed: number;
  entries: SheetEntryOut[];
}

export interface PanelSheetOut {
  sheet_id: number;
  check_run_id: number;
  status: SheetStatus;
  revision: number;
  submitted_at: string | null;
  reopened_at: string | null;
  editable: boolean;
  n_entries: number;
  n_empty: number;
  n_unconfirmed: number;
  sections: SheetSectionOut[];
}

export interface SheetEntryIn {
  level_name: string | null;
  override_reason?: string | null;
  expected_revision: number;
}

export interface SheetRevisionIn {
  expected_revision: number;
}

export interface ComparisonPanelistOut {
  panelist_id: number | null;
  display_name: string;
  on_panel: boolean;
  sheet_id: number | null;
  state: SheetState;
  revision: number | null;
  submitted_at: string | null;
  is_chair?: boolean;
}

/** The panelist who records a group's result. */
export interface PanelChairOut {
  panelist_id: number;
  display_name: string;
  /** The chair's account is switched off, so nobody can record the result. */
  deactivated: boolean;
}

export interface LevelPointsOut {
  level_name: string;
  points: number;
}

export type ProposalConfidence = "decided" | "unsure";

export interface AiProposalOut extends LevelPointsOut {
  confidence?: ProposalConfidence;
}

export interface ComparisonEntryOut {
  panelist_id: number | null;
  sheet_id: number;
  state: SheetStatus;
  level_name: string | null;
  points: number | null;
  override_reason: string | null;
  confirmed: boolean;
}

export interface ComparisonCriterionOut {
  criterion_id: number;
  text: string;
  scope: "paper" | "presentation";
  max_points: number;
  ai_proposal: AiProposalOut | null;
  instructor_level: LevelPointsOut | null;
  entries: ComparisonEntryOut[];
  n_submitted: number;
  mean_points: number | null;
  spread: number | null;
  disagreement: boolean;
}

export interface ComparisonTotalOut {
  panelist_id: number | null;
  sheet_id: number;
  state: SheetStatus;
  total_points: number;
  max_points: number;
  complete: boolean;
  meets_pass_mark: boolean | null;
}

export interface ComparisonSectionOut {
  rubric_id: number;
  title: string;
  position: number;
  pass_mark: number;
  max_points: number;
  criteria: ComparisonCriterionOut[];
  totals: ComparisonTotalOut[];
  panel_mean_total: number | null;
  meets_pass_mark_by_panel_mean: boolean | null;
}

export interface PanelComparisonOut {
  check_run_id: number;
  group_id: number | null;
  group_name: string | null;
  disagreement_spread_fraction: number;
  panelists: ComparisonPanelistOut[];
  sections: ComparisonSectionOut[];
  chair?: PanelChairOut | null;
  /** The recorded result for this check, or null while none is. */
  result?: ResultRecordOut | null;
}

export interface PanelistLevelOut {
  name: string;
  ordinal: number;
  points: number;
  max_points: number;
}

/** A panelist's read-only view of one criterion. What the instructor
 * recorded is null until the panelist submits their own sheet. */
export interface PanelistCriterionOut {
  criterion_id: number;
  text: string;
  type: string;
  weight_importance: string;
  kind: string;
  basis: string | null;
  anchor: string | null;
  reasoning: string | null;
  reason: string | null;
  evidence: EvidenceItem[];
  outcome?: string | null;
  level?: PanelistLevelOut | null;
  resolved?: boolean | null;
}

export interface PanelistSectionOut {
  title: string;
  kind: RubricKind;
  position: number;
  counts_toward_readiness: boolean;
  max_points: number | null;
  pass_mark: number;
  n_levelled: number;
  pending_presentation_points: number;
  n_presentation_criteria: number;
  is_current: boolean;
  needs_review: boolean;
  achieved_points?: number | null;
  rating_basis?: RatingBasis | null;
  rating_basis_label?: string | null;
  meets_pass_mark?: boolean | null;
  n_decided?: number | null;
  criteria: PanelistCriterionOut[];
}

export interface PanelistReportViewOut {
  check_run_id: number;
  manuscript_group_label: string;
  manuscript_original_filename: string | null;
  rubric_title: string;
  llm_mode: string;
  results: PanelistCriterionOut[];
  rubric_sections: PanelistSectionOut[];
}

export interface PanelistReportOut {
  withheld_until_submitted: boolean;
  report: PanelistReportViewOut;
}

export interface PanelSummarySectionOut {
  position: number;
  rubric_id?: number | null;
  title?: string;
  panel_mean_points: number | null;
  max_points: number;
  pass_mark: number;
  meets_pass_mark_by_panel_mean: boolean | null;
}

export interface PanelSummaryOut {
  assigned: number;
  submitted: number;
  drafts: number;
  sections: PanelSummarySectionOut[];
}

export interface ReportOut {
  /** Criterion rows a person stands behind, and rows that only carry a grade the system proposed. */
  n_criteria_confirmed?: number;
  n_criteria_proposed?: number;
  /** Null when nobody is on the group's panel and no sheet exists. */
  panel_summary?: PanelSummaryOut | null;
  comment_count?: number;
}

export interface CommentRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfRegionAnchor {
  kind: "pdf_region";
  page: number;
  rects: CommentRect[];
  quote?: string | null;
}

export interface DocxParagraphAnchor {
  kind: "docx_paragraph";
  paragraph_index: number;
  quote?: string | null;
  /** The few characters before and after the quote in its paragraph; they let
   * the viewer mark only the selected words, and the right occurrence. */
  prefix?: string | null;
  suffix?: string | null;
}

export type CommentAnchor = PdfRegionAnchor | DocxParagraphAnchor;

export interface CommentAuthorOut {
  id: number | null;
  display_name: string;
  role: AccountRole | null;
}

export interface CommentOut {
  id: number;
  check_run_id: number;
  author: CommentAuthorOut;
  is_mine: boolean;
  page: number | null;
  anchor: CommentAnchor;
  quote_verified: boolean;
  body: string;
  created_at: string;
  edited_at: string | null;
  edited: boolean;
}

export interface PaginatedComments {
  items: CommentOut[];
  total: number;
  page: number;
  page_size: number;
}

export interface CommentCreateIn {
  anchor: CommentAnchor;
  body: string;
}

export interface CommentUpdateIn {
  anchor?: CommentAnchor;
  body?: string;
}

/** The public health route; only the fixture flag is read. */
export interface ServiceHealthOut {
  fake_llm?: boolean;
}

export interface CriterionResultOut {
  /** Why no level explanation exists for this row, when the explanation
   * step skipped it: to save AI calls ("quota") or after no usable answer. */
  ai_suggestion_skipped_reason?: "quota" | "failed" | null;
}

// ---- Panelist desk: shared findings, the chair and the recorded result ------
// Appended after the panel's own types. The first block widens payloads that
// already exist above; the rest are new.

export type PanelPassState = "met" | "below" | "waiting";

export interface PanelistChair {
  panelist_id: number;
  display_name: string;
  /** True when the person reading is the chair. */
  is_you: boolean;
  /** The chair's account is switched off, so nobody can record the result. */
  deactivated: boolean;
}

export interface PanelistResultRecord {
  decision: Decision;
  note: string | null;
  recorded_by_name: string | null;
  recorded_by_role: "panel_chair" | "instructor" | null;
  recorded_at: string | null;
  /** Panel members whose sheets were not in when the result was recorded. */
  missing_sheets: string[] | null;
}

export interface HomeCheckOut {
  result_recorded?: boolean;
}

export interface HomeGroupOut {
  chair?: PanelistChair | null;
  is_chair?: boolean;
}

export interface PanelSheetOut {
  chair?: PanelistChair | null;
  is_chair?: boolean;
  /** The chair's result stands: the sheet is frozen until it is reopened. */
  result_recorded?: boolean;
}

export interface PanelistSectionOut {
  /** The panel's mean on this rubric and how it stands against the pass mark. */
  panel_points?: number | null;
  panel_max_points?: number | null;
  panel_sheets?: number | null;
  panel_assigned?: number | null;
  panel_state?: PanelPassState | null;
}

export interface PanelistReportViewOut {
  assessment_revision?: number | null;
  /** The system's reading of the check: a suggestion, never the result. */
  status?: ReadinessStatus | null;
  reason?: string | null;
  result?: PanelistResultRecord | null;
  panel_assigned?: number | null;
  panel_submitted?: number | null;
  system_reading_note?: string | null;
}

export type FindingAction = "dismissed" | "confirmed" | "source_confirmed" | "reopened" | "values_corrected" | "annotated";

/** A finding as the panel sees it: one shared state, with who last acted. */
export interface PanelistFlagOut {
  id: number;
  check_kind: string;
  severity: "high" | "med" | "low";
  criterion_text: string | null;
  evidence_excerpt: string;
  page_anchor: string;
  is_passage_level: boolean;
  problem_kind: string | null;
  cited_text: string | null;
  matched_ref: number | null;
  overridden?: boolean;
  finding_confirmed?: boolean;
  confirmed_citation_source?: boolean;
  last_action?: FindingAction | null;
  last_actor_name?: string | null;
  last_actor_role?: "panelist" | "instructor" | null;
  last_action_at?: string | null;
  /** True when the last action on the finding was the reading panelist's own. */
  last_actor_is_you?: boolean | null;
  state_note?: string | null;
  annotation?: string | null;
  annotation_by_name?: string | null;
  /** Every panelist's note on the finding, oldest first. */
  notes?: PanelistFindingNote[];
}

export interface PanelistFindingNote {
  author_name: string;
  /** "annotated" for a plain note, else the action the words came with. */
  action?: string;
  is_you?: boolean | null;
  at: string;
  text: string;
}

export interface PanelistReportOut {
  flags?: PanelistFlagOut[];
  chair?: PanelistChair | null;
  is_chair?: boolean;
  result_recorded?: boolean;
}

export interface PanelistFindingHistoryItem {
  action: FindingAction;
  actor_name: string;
  actor_role: "panelist" | "instructor";
  at: string;
  note: string | null;
}

export interface PanelistFindingHistory {
  flag_id: number;
  items: PanelistFindingHistoryItem[];
}

export interface PanelistFindingActionOut {
  flags: PanelistFlagOut[];
  unchanged_ids: number[];
  batch_id: string | null;
  report: PanelistReportOut;
}

export interface PanelistChairSeat extends ComparisonPanelistOut {
  is_chair?: boolean;
}

/** The chair's side-by-side of the sheets submitted so far. */
export interface PanelistChairComparisonOut extends Omit<PanelComparisonOut, "panelists" | "chair" | "result"> {
  panelists: PanelistChairSeat[];
  chair?: PanelistChair | null;
  result?: PanelistResultRecord | null;
}

export interface PanelistDecisionIn {
  decision: Decision;
  note?: string | null;
  expected_revision: number;
}

export interface PanelistReopenIn {
  reason: string;
  expected_revision: number;
}

// Panelist desk: fields the backend adds to findings and the result rules.
// All optional, so the desk reads them when present and falls back when not.
export interface PanelistFlagOut {
  /** The finding's number on the check, the same one the instructor sees. */
  ordinal?: number | null;
  /** The finding's title, as the instructor side names it. */
  title?: string | null;
  /** The check it comes from, in the instructor's words. */
  check_family?: string | null;
  what_to_check?: string | null;
  location?: string | null;
  /** The numbers it rests on: reported against recalculated, and the values used. */
  arithmetic?: { reported?: string | null; recalculated?: string | null; values?: { label: string; value: string | number }[] } | null;
}

/** Whether recording one result needs a written note, and why. */
export interface PanelistNoteRule {
  note_required: boolean;
  because?: ("panel_pass_mark" | "system_reading")[];
  reason?: string | null;
}

/** When the chair's note is required, per result, stated before they choose. */
export interface PanelistNoteRules {
  min_length: number;
  panel_state: PanelPassState;
  panel_reading?: string | null;
  by_decision: Partial<Record<Decision, PanelistNoteRule>>;
}

export interface PanelistReportOut {
  decision_note_rules?: PanelistNoteRules | null;
}

export interface PanelistRestoreIn {
  reason: string;
  expected_revision: number;
}

export interface PanelistReportOut {
  /** The saved detail behind each finding: reasoning, compared numbers, pairs. */
  finding_details?: PublicFindingDetailOut[];
}
