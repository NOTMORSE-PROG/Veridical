// The instructor facilitates and reads (D-043): the panel judges and the
// chair records. These tests render the report and the review workspace as
// the instructor, on every step and on a selected finding, and look for any
// control that would judge. A control the server refuses would be a dead
// button, so none may be drawn.
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CriterionResultOut, FlagOut, FlagSummaryOut, ManuscriptViewerOut, ReportOut } from "../api/types";
import { SignalDocumentViewerPage } from "../document/SignalDocumentViewer";
import { renderWithReviewProviders as renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { SignalReportPage } from "./SignalReport";

vi.mock("../document/PdfPane", () => ({ PdfPane: () => <div>PDF source</div> }));
vi.mock("../document/DocxPane", () => ({ DocxPane: () => <div>DOCX source</div> }));
vi.mock("../document/ReuseExplorePanel", () => ({ ReuseExplorePanel: () => <div>Passage exploration</div> }));

// Every way an instructor could judge, by the name of its control.
const JUDGING = [
  /^approve/i, /return for revision/i, /^reject/i, /reopen this decision/i, /record (your )?decision/i, /record the result/i,
  /meets criterion/i, /does not meet/i, /mark as (meets|does not)/i, /accept (the )?(ai|system|suggested)/i, /save (grade|judgment|note)/i,
  /grade this criterion/i, /change (grade|levels?)( in review)?/i, /needs? (a )?document/i,
  /dismiss finding/i, /override/i, /confirm this (source|finding)/i, /^confirm( finding)?$/i, /correct (the )?values/i,
  /save (an )?annotation/i, /add (a )?note/i, /mark (as )?(reviewed|resolved)/i,
  /select (all|every|this)/i, /resolve (the )?selected/i, /dismiss selected/i, /confirm selected/i,
];

const VIEWER: ManuscriptViewerOut = {
  manuscript_id: 10, original_filename: "group.pdf", source_format: "pdf", available: true, unavailable_reason: null, purged_at: null,
  page_count: 12, regions: [{ flag_id: 7, kind: "page_only", page: 3, end_page: null, bbox: null, all_bboxes: [], paragraph: null, index: null }],
};

const SUMMARY: FlagSummaryOut = {
  id: 7, check_kind: "internal_agreement", severity: "high", criterion_text: null,
  evidence_excerpt: "The abstract and findings list different participant totals.", page_anchor: "page 3",
  overridden: false, is_passage_level: false, first_upload_context: false, confirmed_citation_source: false, problem_kind: "numeric_mismatch",
};
const DISMISSED: FlagSummaryOut = { ...SUMMARY, id: 8, evidence_excerpt: "A second passage.", overridden: true };

const FLAG: FlagOut = {
  assessment_revision: 0, id: 7, check_result_id: 9, check_run_id: 5, manuscript_group_label: "Group Syntax", check_kind: "internal_agreement",
  criterion_text: null, severity: "high", confidence: 0.9, evidence_excerpt: SUMMARY.evidence_excerpt, page_anchor: SUMMARY.page_anchor,
  annotation: null, overridden: false, override_reason: null, ai_verdict_summary: "possible_mismatch", ai_reasoning: "The totals differ.",
  llm_mode: "real", is_passage_level: false, passage_pair: null, first_upload_context: false, evidence_unavailable: false,
  citation_source_key: null, confirmed_citation_source: false,
};

const ROW = (over: Partial<CriterionResultOut>): CriterionResultOut => ({
  criterion_id: 1, check_result_id: 11, text: "Has an abstract", type: "structural", kind: "structural", weight: 1, weight_importance: "high",
  outcome: "passed", score: 100, basis: null, anchor: null, reasoning: null, reason: null, evidence: [], resolution: null, ...over,
} as CriterionResultOut);

const REPORT: ReportOut = {
  assessment_revision: 0, check_run_id: 5, manuscript_id: 10, manuscript_group_label: "Group Syntax", manuscript_original_filename: "group.pdf",
  rubric_title: "T.I.P. Capstone Rubric", status: "conditionally_ready", composite_score: 76, thresholds: { ready_min_score: 85, not_ready_max_score: 60 },
  reason: "One criterion is left for the panel.", flag_deduction: 0, unresolved_high_flag_count: 1,
  decision: "approved", decided_at: "2026-12-02T08:00:00Z", decision_note: "Looks ready.", pending_review_count: 1,
  result_record: { decision: "approved", note: "Looks ready.", recorded_by_name: "Dr. Reyes", recorded_by_role: "panel_chair", recorded_at: "2026-12-02T08:00:00Z", missing_sheets: [] },
  rubric_is_current: true, llm_mode: "real", rubric_needs_review: false, rubric_parse_issues: null, previous_status: null,
  previous_composite_score: null, integrity_check_status: [],
  results: [
    ROW({}),
    ROW({ criterion_id: 2, check_result_id: 12, text: "States the problem", type: "semantic", kind: "semantic", outcome: "escalated", score: null, basis: "llm" }),
    ROW({ criterion_id: 3, check_result_id: 13, text: "Has a bibliography", resolution: { type: "mark_pass", reason: "Checked.", ai_majority_verdict: null } as never }),
  ],
};

function stub() {
  vi.stubGlobal("fetch", stubFetchByPath({
    "/check-runs/5/document": VIEWER, "/check-runs/5/report": REPORT, "/check-runs/5/escalated": [],
    "/check-runs/5/flags": [SUMMARY, DISMISSED], "/check-runs/5/document/reuse-matches": { passage_archive_size_n: 0, matches: [] },
    "/check-runs/5/share": null, "/flags/7": FLAG, "/flags/7/history": { flag_id: 7, items: [] },
    "/check-runs/5/panel": { check_run_id: 5, group_id: 4, group_name: "Group Syntax", disagreement_spread_fraction: 0.25, panelists: [], sections: [],
      chair: { panelist_id: 1, display_name: "Dr. Reyes", deactivated: false }, result: REPORT.result_record },
  }));
}

function judgingControls(): string[] {
  const named = [...screen.queryAllByRole("button"), ...screen.queryAllByRole("link"), ...screen.queryAllByRole("checkbox"), ...screen.queryAllByRole("radio")]
    .map((element) => element.getAttribute("aria-label") ?? element.textContent ?? "");
  return named.filter((name) => JUDGING.some((pattern) => pattern.test(name.trim())));
}

afterEach(() => vi.unstubAllGlobals());

describe("the judging-control check itself", () => {
  it("finds a judging button and a judging link when one is drawn", () => {
    render(<><button>Dismiss finding</button><a href="/x">Grade this criterion: A</a><button>Open review</button></>);
    expect(judgingControls()).toEqual(["Dismiss finding", "Grade this criterion: A"]);
  });
});

describe("the instructor's report and review workspace judge nothing", () => {
  it("draws no judging control on the report", async () => {
    stub();
    renderWithProviders(<SignalReportPage />, { route: "/report/5", path: "/report/:checkRunId" });
    await screen.findByRole("heading", { name: "Panel and result" });
    await screen.findByText("Has a bibliography");
    expect(judgingControls()).toEqual([]);
    // What was recorded is shown, with who recorded it.
    expect(await screen.findByText(/Recorded by Dr\. Reyes \(panel chair\)/)).toBeVisible();
  });

  it.each(["findings", "grades", "decision"])("draws no judging control on the %s step of the review", async (step) => {
    stub();
    const route = step === "findings" ? "/report/5/document?view=queue&pane=review" : `/report/5/document?view=decision&step=${step}&pane=review`;
    renderWithProviders(<SignalDocumentViewerPage />, { route, path: "/report/:checkRunId/document" });
    await screen.findByRole("tab", { name: /^Findings/ });
    await waitFor(() => expect(screen.getByRole("tab", { name: step === "findings" ? /^Findings/ : step === "grades" ? /^Grades/ : /^Panel/ })).toHaveAttribute("aria-selected", "true"));
    await screen.findAllByRole("tabpanel");
    expect(judgingControls()).toEqual([]);
  });

  it("draws no judging control on a selected finding, only its shared state", async () => {
    stub();
    renderWithProviders(<SignalDocumentViewerPage />, { route: "/report/5/document?flag=7", path: "/report/:checkRunId/document" });
    expect(await screen.findByRole("heading", { name: "Where this finding stands" })).toBeVisible();
    expect(judgingControls()).toEqual([]);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
});
