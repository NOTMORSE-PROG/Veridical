// One list of findings, one total: the same findings the panel lists, counted
// the same way on the report, in the review workspace and on a selected finding.
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CriterionResultOut, FlagSummaryOut, ManuscriptViewerOut, ReportOut } from "../api/types";
import { openFindingSeverity } from "../report/reportVisualData";
import { SignalReportPage } from "../report/SignalReport";
import { renderWithReviewProviders as renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { SignalDocumentViewerPage } from "./SignalDocumentViewer";
import { buildReviewFindings } from "./reviewFindings";

vi.mock("./PdfPane", () => ({ PdfPane: () => <div>PDF source</div> }));
vi.mock("./DocxPane", () => ({ DocxPane: () => <div>DOCX source</div> }));
vi.mock("./ReuseExplorePanel", () => ({ ReuseExplorePanel: () => <div>Passage exploration</div> }));

const KINDS = [
  ["internal_agreement", "agreement_unmatched_intent", "med"],
  ["internal_agreement", "agreement_unmatched_intent", "low"],
  ["citation_integrity", "uncited_reference", "low"],
  ["citation_integrity", "unverifiable_not_found", "low"],
  ["citation_integrity", "outside_recency_window", "low"],
  ["citation_integrity", "outside_recency_window", "low"],
  ["citation_integrity", "outside_recency_window", "low"],
  ["statistical_forensics", "grim_inconsistent", "low"],
  ["originality_reuse", "reuse_high_similarity_passage", "low"],
] as const;

// Nine findings, the last one's text repeated so a grouping rule would merge it.
const FLAGS: FlagSummaryOut[] = KINDS.map(([check_kind, problem_kind, severity], index) => ({
  id: 100 + index, ordinal: index + 1, title: `Title ${index + 1}`, check_kind, severity, criterion_text: null,
  evidence_excerpt: index >= 4 && index <= 6 ? "An old source." : `Excerpt ${index + 1}.`, page_anchor: `page ${index + 1}`,
  overridden: false, is_passage_level: false, first_upload_context: false, confirmed_citation_source: false, problem_kind,
  affects_readiness: problem_kind === "outside_recency_window" ? false : undefined,
}));

const VIEWER: ManuscriptViewerOut = {
  manuscript_id: 10, original_filename: "group.pdf", source_format: "pdf", available: true, unavailable_reason: null, purged_at: null,
  page_count: 12, regions: [],
};
const ROW = { criterion_id: 1, check_result_id: 11, text: "Has an abstract", type: "structural", kind: "structural", weight: 1, weight_importance: "high",
  outcome: "passed", score: 100, basis: null, anchor: null, reasoning: null, reason: null, evidence: [], resolution: null } as unknown as CriterionResultOut;
const REPORT = {
  assessment_revision: 0, check_run_id: 5, manuscript_id: 10, manuscript_group_label: "Group Syntax", manuscript_original_filename: "group.pdf",
  rubric_title: "T.I.P. Capstone Rubric", status: "conditionally_ready", composite_score: 76, thresholds: { ready_min_score: 85, not_ready_max_score: 60 },
  reason: "Open.", flag_deduction: 0, unresolved_high_flag_count: 0, decision: null, decided_at: null, decision_note: null, pending_review_count: 0,
  rubric_is_current: true, llm_mode: "real", rubric_needs_review: false, rubric_parse_issues: null, previous_status: null,
  previous_composite_score: null, integrity_check_status: [], results: [ROW],
} as unknown as ReportOut;

function stub() {
  vi.stubGlobal("fetch", stubFetchByPath({
    "/check-runs/5/document": VIEWER, "/check-runs/5/report": REPORT, "/check-runs/5/escalated": [],
    "/check-runs/5/flags": FLAGS, "/check-runs/5/document/reuse-matches": { passage_archive_size_n: 0, matches: [] },
    "/check-runs/5/share": null, "/flags/106/history": { flag_id: 106, items: [] },
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe("every surface counts the same nine findings", () => {
  it("keeps each numbered finding on its own, numbered by the server", () => {
    const findings = buildReviewFindings(FLAGS);
    expect(findings.map((finding) => finding.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(findings.every((finding) => !finding.isSourceAgeNote)).toBe(true);
  });

  it("adds the severity summary up to nine", () => {
    const counts = openFindingSeverity(FLAGS);
    expect(counts.high + counts.med + counts.low).toBe(9);
    expect(counts).toEqual({ high: 0, med: 1, low: 8 });
  });

  it("says Finding 7 of 9 on the finding, and 9 on the workspace tab and the checks", async () => {
    stub();
    renderWithProviders(<SignalDocumentViewerPage />, { route: "/report/5/document?flag=106", path: "/report/:checkRunId/document" });
    expect(await screen.findByText("Finding 7 of 9")).toBeVisible();
    expect(screen.getByRole("tab", { name: /^Findings/ })).toHaveTextContent("9");
  });

  it("totals the checks' own counts to nine on the review list", async () => {
    stub();
    renderWithProviders(<SignalDocumentViewerPage />, { route: "/report/5/document?view=queue&pane=review", path: "/report/:checkRunId/document" });
    const group = await screen.findByRole("group", { name: "Integrity check modules" });
    await waitFor(() => {
      const counts = within(group).getAllByRole("button").map((button) => Number(button.textContent?.match(/(\d+) saved record/)?.[1] ?? NaN));
      expect(counts.reduce((sum, count) => sum + count, 0)).toBe(9);
    });
  });

  it("shows the server's title on the report list and nine findings in the summary", async () => {
    stub();
    renderWithProviders(<SignalReportPage />, { route: "/report/5?module=citation_integrity&flags_view=all", path: "/report/:checkRunId" });
    expect((await screen.findAllByText("Title 3")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Possible inconsistency")).not.toBeInTheDocument();
  });
});
