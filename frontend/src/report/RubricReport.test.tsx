import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiSuggestion, CriterionResultOut, OutcomeRollupRow, ReportOut, RubricSection } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { AiSuggestionDisclosure } from "./AiSuggestion";
import { OutcomeRollup } from "./OutcomeRollup";
import { RubricPointsPanel, RubricSectionList } from "./RubricSections";
import { rubricResult } from "./rubricResult";

const ROW: CriterionResultOut = {
  criterion_id: 31, text: "Findings are discussed against prior literature", type: "semantic", weight: 1, weight_importance: "med",
  kind: "semantic", outcome: "passed", score: 75, basis: "llm", anchor: null, reasoning: null, reason: null, evidence: [], resolution: null,
  level: { name: "Proficient", ordinal: 3, points: 3, max_points: 4 },
};

function section(overrides: Partial<RubricSection> = {}): RubricSection {
  return {
    rubric_id: 9, title: "Capstone Format", kind: "general", position: 0, counts_toward_readiness: true,
    achieved_points: 43, max_points: 50, rating_percent: 86, rating_basis: "recorded", rating_basis_label: "Recorded points",
    pass_mark: 80, meets_pass_mark: true, provisional_meets_pass_mark: null, n_decided: 2, n_levelled: 2,
    pending_presentation_points: 0, n_presentation_criteria: 0, is_current: true, needs_review: false, criteria: [ROW],
    ...overrides,
  };
}

const SUGGESTION: AiSuggestion = {
  level_rationale: "The discussion compares three findings with cited work.",
  next_level_gap: "No comparison with studies that disagree.",
  raise_actions: ["Compare the main finding with a study that found otherwise.", "State what the difference means.", "Name the limits.", "A fourth action that is never shown."],
  for_level: "Proficient",
  label: "Suggestion from automatic grading. Not checked against the manuscript and not part of the grade.",
  proposed_only: false,
};

describe("rubric points (D-038)", () => {
  it("states met or below only for recorded points, and only a suggestion for automatic points", () => {
    expect(rubricResult(section()).long).toBe("Pass mark met");
    expect(rubricResult(section({ meets_pass_mark: false })).long).toBe("Below pass mark");
    expect(rubricResult(section({ meets_pass_mark: null, n_decided: 1 })).long).toMatch(/^Not yet determined: 1 of 2/);
    const automatic = section({ rating_basis: "automatic", meets_pass_mark: null, provisional_meets_pass_mark: true });
    expect(rubricResult(automatic).long).toBe("Suggested only: would meet the pass mark once confirmed");
    expect(rubricResult({ ...automatic, provisional_meets_pass_mark: null }).long).toBe("Met or not met is stated once the levels are confirmed");
    expect(rubricResult(section({ achieved_points: null, max_points: null, rating_percent: null })).short).toBe("No points scale");
  });

  it("labels automatic points as suggested and never shows a final result for them", () => {
    renderWithProviders(<RubricSectionList checkRunId={5} readinessBasis="The readiness band is based on: Capstone Format."
      sections={[section({ rating_basis: "automatic", rating_basis_label: "Suggested points from automatic grades, not yet confirmed by the instructor", meets_pass_mark: null, provisional_meets_pass_mark: true })]} />);
    const panel = screen.getByRole("region", { name: "Capstone Format" });
    expect(within(panel).getByText("Suggested points", { selector: "dt" })).toBeVisible();
    expect(within(panel).getByText("43 of 50")).toBeVisible();
    expect(within(panel).getByText("Suggested only: would meet the pass mark once confirmed")).toBeVisible();
    expect(within(panel).queryByText("Pass mark met")).not.toBeInTheDocument();
    expect(within(panel).getByText(/Suggested points from automatic grades/)).toBeVisible();
    expect(screen.getByText("The readiness band is based on: Capstone Format.")).toBeVisible();
    expect(screen.getByText("These are each rubric's own points. They are separate from the readiness band.")).toBeVisible();
  });

  it("shows recorded points with their pass mark result, role, pending presentation points and markers", () => {
    renderWithProviders(<RubricSectionList checkRunId={5} sections={[
      section(),
      section({ rubric_id: 12, title: "SO Research", kind: "student_outcome", position: 1, counts_toward_readiness: false, meets_pass_mark: false,
        needs_review: true, is_current: false, n_presentation_criteria: 2, pending_presentation_points: 8, criteria: [] }),
    ]} />);
    const first = screen.getByRole("region", { name: "Capstone Format" });
    expect(within(first).getByText("Points", { selector: "dt" })).toBeVisible();
    expect(within(first).getByText("86 out of 100")).toBeVisible();
    expect(within(first).getByText("80 out of 100 (40 of 50 points)")).toBeVisible();
    expect(within(first).queryByText(/%/)).not.toBeInTheDocument();
    expect(within(first).getByText("Pass mark met")).toBeVisible();
    expect(within(first).getByText("Counts toward readiness")).toBeVisible();
    expect(within(first).getByRole("cell", { name: "3 of 4" })).toBeVisible();
    const second = screen.getByRole("region", { name: "SO Research" });
    expect(within(second).getByText("Below pass mark")).toBeVisible();
    expect(within(second).getByText("Reported only")).toBeVisible();
    expect(within(second).getByText("Rubric needs review")).toBeVisible();
    expect(within(second).getByText("A newer version exists")).toBeVisible();
    expect(within(second).getByText(/2 presentation criteria are scored by the panel at the defense: 8 points pending/)).toBeVisible();
    expect(within(second).getByRole("link", { name: "Open the criterion records: SO Research" })).toHaveAttribute("href", expect.stringContaining("/report/5/document"));
  });

  it("keeps the summary panel apart from the band, with one line per rubric", () => {
    renderWithProviders(<RubricPointsPanel sections={[section(), section({ title: "SO Research", position: 1, rating_basis: "automatic", meets_pass_mark: null, provisional_meets_pass_mark: false })]} />);
    const panel = screen.getByRole("region", { name: "Rubric points" });
    expect(within(panel).getByText("43 of 50 points")).toBeVisible();
    expect(within(panel).getByText("Suggested 43 of 50 points")).toBeVisible();
    expect(within(panel).getByText("Met")).toBeVisible();
    expect(within(panel).getByText("Suggested: would be below")).toBeVisible();
    expect(within(panel).queryByText(/Ready|Needs Review/)).not.toBeInTheDocument();
  });
});

describe("AI level explanation (V-102 payload)", () => {
  it("renders nothing when the row carries no suggestion", () => {
    const { container } = render(<AiSuggestionDisclosure suggestion={undefined} criterionText="A" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("stays closed until asked, then shows the payload's label, why, the gap and at most three actions", () => {
    render(<AiSuggestionDisclosure suggestion={SUGGESTION} level={ROW.level} criterionText={ROW.text} />);
    const toggle = screen.getByRole("button", { name: `Why this level, and what would raise it: ${ROW.text}` });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(SUGGESTION.label)).not.toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByText(SUGGESTION.label)).toBeVisible();
    expect(screen.getByText("Not a decision")).toBeVisible();
    expect(screen.getByText(SUGGESTION.level_rationale!)).toBeVisible();
    expect(screen.getByText(SUGGESTION.next_level_gap!)).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.queryByText("A fourth action that is never shown.")).not.toBeInTheDocument();
    expect(screen.queryByText(/not the recorded grade/)).not.toBeInTheDocument();
  });

  it("says when it explains a proposed level other than the recorded grade, and covers a missing explanation", () => {
    render(<AiSuggestionDisclosure criterionText="A" suggestion={{ ...SUGGESTION, proposed_only: true, level_rationale: null, label: "Label for the proposed level." }} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Label for the proposed level.")).toBeVisible();
    expect(screen.getByText(/Proficient \(the level the automatic grading proposed, not the recorded grade\)/)).toBeVisible();
    expect(screen.getByText("No explanation was recorded for this suggestion.")).toBeVisible();
  });

  it("says a pass, partial or fail grade in words", () => {
    render(<AiSuggestionDisclosure criterionText="A" suggestion={{ ...SUGGESTION, for_level: "partial" }} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Partly meets the criterion")).toBeVisible();
    expect(screen.getByText(SUGGESTION.next_level_gap!)).toBeVisible();
  });

  it("treats a pass as the top of a criterion without levels", () => {
    render(<AiSuggestionDisclosure criterionText="A" suggestion={{ ...SUGGESTION, for_level: "pass", next_level_gap: null, raise_actions: [] }} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("Meets the criterion")).toBeVisible();
    expect(screen.getByText("This is the highest level.")).toBeVisible();
  });

  it("says the highest level is the highest instead of a gap", () => {
    render(<AiSuggestionDisclosure criterionText="A" level={{ name: "Exemplary", ordinal: 4, points: 4, max_points: 4 }}
      suggestion={{ ...SUGGESTION, for_level: "Exemplary", next_level_gap: null, raise_actions: [] }} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("This is the highest level.")).toBeVisible();
  });
});

const OUTCOME: OutcomeRollupRow = {
  so_set_id: 3, so_set_title: "BSIT outcomes", outcome_id: 7, code: "SO1", title: "Apply computing knowledge",
  achieved_points: 21, max_points: 28, rating_percent: 74.6, rating_percent_label: "Share of possible points",
  rating_basis: "automatic", rating_basis_label: "Suggested points from automatic grades", n_criteria: 4, n_shared_criteria: 1,
  n_decided: 3, n_confirmed: 1, n_levelled: 3, contributing_rubrics: [{ position: 0, title: "Capstone Format", counts_toward_readiness: true }, { position: 1, title: "SO Research", counts_toward_readiness: false }],
  reported_only_note: "SO1 (BSIT outcomes) includes points from a rubric that is reported only in this check and does not count toward the readiness band: SO Research.",
  pending_presentation_points: 5,
};

function report(overrides: Partial<ReportOut> = {}): ReportOut {
  return {
    check_run_id: 5, assessment_revision: 1, manuscript_id: 5, manuscript_group_label: "Group Alpha", manuscript_original_filename: "alpha.pdf",
    rubric_title: "Capstone Format", status: "needs_review", composite_score: 70, thresholds: {}, reason: null, flag_deduction: 0,
    unresolved_high_flag_count: 0, llm_mode: "fake", results: [], decision: null, decided_at: null, decision_note: null,
    pending_review_count: 0, rubric_is_current: true, rubric_needs_review: false, rubric_parse_issues: null, previous_status: null,
    previous_composite_score: null, integrity_check_status: [],
    so_rollup: [OUTCOME], so_untagged_criteria: 2, so_rollup_note: "A criterion tagged with more than one Student Outcome counts toward each of them.",
    ...overrides,
  } as ReportOut;
}

describe("Student Outcomes roll-up", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows each outcome's points with the payload's labels, contributing rubrics, and every note", () => {
    renderWithProviders(<OutcomeRollup report={report({ so_tags_refreshed_note: "The Student Outcome tags of this check were refreshed on Nov 28, after the final decision was recorded." })} />);
    // First the bars: one per outcome, the quiet tint while the points are only suggested.
    const bars = screen.getByRole("list", { name: "Student Outcomes, BSIT outcomes" });
    expect(within(bars).getByText("SO1")).toBeVisible();
    expect(within(bars).getByText("Suggested 21 of 28 points")).toBeVisible();
    expect(within(bars).getByTestId("points-bar")).toHaveAttribute("data-basis", "suggested");
    expect(within(bars).getByTestId("points-bar").querySelector("[data-part='fill']")).toHaveAttribute("width", "75%");
    // An outcome carries no pass mark, so no tick is drawn.
    expect(within(bars).getByTestId("points-bar").querySelector("[data-part='tick']")).toBeNull();
    // The table keeps every number and is one click away.
    expect(screen.queryByRole("table", { name: "BSIT outcomes" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table", { name: "BSIT outcomes" });
    expect(within(table).getByRole("columnheader", { name: "Share of possible points" })).toBeVisible();
    expect(within(table).getByText("Suggested 21 of 28")).toBeVisible();
    // A whole number, like the rubric's own rating, never 74.6.
    expect(within(table).getByText("75 out of 100")).toBeVisible();
    expect(within(table).getByText("4 criteria tagged, 3 with levels: 1 confirmed, 2 proposed")).toBeVisible();
    expect(within(table).getByText("Suggested points from automatic grades")).toBeVisible();
    expect(within(table).getByText("SO Research (reported only)")).toBeVisible();
    // The notes that qualify the bars are counted on their toggle and open in place.
    expect(screen.getByText(OUTCOME.reported_only_note!)).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Notes on these points (4)" }));
    expect(screen.getByText(OUTCOME.reported_only_note!)).toBeVisible();
    expect(screen.getByText(/SO1 \(BSIT outcomes\): 5 presentation points are scored by the panel/)).toBeVisible();
    expect(screen.getByText("2 criteria have no outcome tag and are not counted here.")).toBeVisible();
    expect(screen.getByText(/counts toward each of them/)).toBeVisible();
    expect(screen.getByText(/refreshed on Nov 28, after the final decision/)).toBeVisible();
    expect(screen.queryByText(/pass mark|Met\b|Below/i)).not.toBeInTheDocument();
  });

  it("says when no criterion is tagged and links to the rubrics", () => {
    renderWithProviders(<OutcomeRollup report={report({ so_rollup: [], so_untagged_criteria: 6 })} />);
    expect(screen.getByText(/No criterion in these rubrics has an outcome tag/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Rubrics" })).toHaveAttribute("href", "/rubric");
  });

  it("refreshes the tags straight away before a decision", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ check_run_id: 5, rows_before: 3, rows_after: 5, refreshed_at: "2026-11-28T03:00:00Z", after_decision: false }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    renderWithProviders(<OutcomeRollup report={report()} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh outcome tags" }));
    expect(await screen.findByText("Outcome tags refreshed. 5 tags apply to this check now, 3 before.")).toBeVisible();
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toContain("/check-runs/5/outcome-tags/refresh");
    expect(JSON.parse(String(call[1].body))).toEqual({ confirm_after_decision: false });
  });

  it("asks first after the decision, and sends the confirmation only from the dialog", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ check_run_id: 5, rows_before: 3, rows_after: 4, refreshed_at: "2026-11-28T03:00:00Z", after_decision: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    renderWithProviders(<OutcomeRollup report={report({ decision: "approved" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh outcome tags" }));
    const dialog = await screen.findByRole("dialog", { name: "Refresh outcome tags after the decision?" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "Keep current tags" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Refresh tags" }));
    expect(await screen.findByText("Outcome tags refreshed. 4 tags apply to this check now, 3 before.")).toBeVisible();
    const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(call[1].body))).toEqual({ confirm_after_decision: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the confirmation when the decision was recorded elsewhere since the page loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "outcome_tags_after_decision", message: "Confirm to refresh anyway." } }), { status: 409 })));
    renderWithProviders(<OutcomeRollup report={report()} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh outcome tags" }));
    expect(await screen.findByRole("dialog", { name: "Refresh outcome tags after the decision?" })).toBeVisible();
    await waitFor(() => expect(screen.queryByText("The tags could not be refreshed")).not.toBeInTheDocument());
  });
});
