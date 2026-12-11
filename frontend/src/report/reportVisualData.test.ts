import { describe, expect, it } from "vitest";
import type { FlagSummaryOut, ReportOut, RubricLevel, RubricSection } from "../api/types";
import {
  criteriaProgress,
  criterionState,
  levelPointSteps,
  levelScaleSteps,
  openFindingSeverity,
  panelProgress,
  pointsBar,
  pointsText,
  rubricPoints,
} from "./reportVisualData";

function section(overrides: Partial<RubricSection> = {}): Pick<RubricSection, "title" | "achieved_points" | "max_points" | "pass_mark" | "rating_basis"> {
  return { title: "Capstone Format", achieved_points: 19, max_points: 36, pass_mark: 80, rating_basis: "recorded", ...overrides };
}

type ProgressReport = Pick<ReportOut, "results" | "pending_review_count" | "n_criteria_confirmed" | "n_criteria_proposed">;

function row(outcome: ReportOut["results"][number]["outcome"], resolved = false): ReportOut["results"][number] {
  return { outcome, resolution: resolved ? { type: "mark_pass", reason: "" } : null } as ReportOut["results"][number];
}

function flag(overrides: Partial<FlagSummaryOut>): FlagSummaryOut {
  return {
    id: 1, check_kind: "citation_integrity", problem_kind: "citation_unverifiable", severity: "med", evidence_excerpt: "A", criterion_text: null,
    page_anchor: "p. 1", overridden: false, finding_confirmed: false, ...overrides,
  } as FlagSummaryOut;
}

describe("points bar", () => {
  it("fills by achieved over possible and puts the tick at the pass mark", () => {
    expect(pointsBar(19, 36, 80, "recorded")).toEqual({ fill: "52.778%", tick: "80%", basis: "recorded" });
    expect(pointsBar(9, 12, 75, "suggested")).toEqual({ fill: "75%", tick: "75%", basis: "suggested" });
  });

  it("never overflows the track and draws no tick without a usable pass mark", () => {
    expect(pointsBar(40, 36, null, "recorded")).toEqual({ fill: "100%", tick: null, basis: "recorded" });
    expect(pointsBar(-2, 36, 0, "recorded").fill).toBe("0%");
    expect(pointsBar(5, 0, 80, "recorded")).toEqual({ fill: "0%", tick: null, basis: "recorded" });
    expect(pointsBar(5, 10, 120, "recorded").tick).toBeNull();
  });

  it("says the points in the rubric's own form, marked suggested until confirmed", () => {
    expect(pointsText(19, 36, "recorded")).toBe("19 of 36 points");
    expect(pointsText(12.5, 16, "suggested")).toBe("Suggested 12.5 of 16 points");
  });

  it("gives a rubric its bar, its numbers and one spoken sentence, with no percent sign", () => {
    const model = rubricPoints(section())!;
    expect(model.bar).toEqual({ fill: "52.778%", tick: "80%", basis: "recorded" });
    expect(model.points).toBe("19 of 36 points");
    expect(model.passMark).toBe("Pass mark: 80 out of 100 (28.8 of 36 points)");
    expect(model.spoken).toBe("Capstone Format: 19 of 36 points. Pass mark: 80 out of 100 (28.8 of 36 points).");
    expect(model.spoken).not.toContain("%");
  });

  it("draws automatic points as suggested and nothing for a rubric with no points scale", () => {
    expect(rubricPoints(section({ rating_basis: "automatic" }))!.bar.basis).toBe("suggested");
    expect(rubricPoints(section({ rating_basis: "automatic" }))!.points).toBe("Suggested 19 of 36 points");
    expect(rubricPoints(section({ achieved_points: null, max_points: null }))).toBeNull();
    expect(rubricPoints(section({ max_points: 0 }))).toBeNull();
  });
});

describe("criteria progress", () => {
  it("splits every criterion into confirmed, proposed and not graded from the report's own counts", () => {
    const report: ProgressReport = { results: Array.from({ length: 8 }, () => row("escalated")), pending_review_count: 7, n_criteria_confirmed: 1, n_criteria_proposed: 5 };
    const model = criteriaProgress(report);
    expect(model.segments.map((segment) => [segment.id, segment.value])).toEqual([["confirmed", 1], ["proposed", 5], ["ungraded", 2]]);
    expect(model.segments.reduce((sum, segment) => sum + segment.value, 0)).toBe(model.total);
    expect(model.waiting).toBe(7);
    expect(model.spoken).toBe("8 criteria: 1 confirmed, 5 proposed, 2 not graded. 7 with no system level.");
  });

  it("falls back to the rows for a report without those counts", () => {
    const report: ProgressReport = { results: [row("passed", true), row("failed"), row("escalated"), row("not_applicable")], pending_review_count: 1 };
    expect(criteriaProgress(report).segments.map((segment) => segment.value)).toEqual([1, 1, 2]);
  });

  it("never lets the parts add up to more than the criteria there are", () => {
    const report: ProgressReport = { results: [row("passed"), row("passed")], pending_review_count: 0, n_criteria_confirmed: 2, n_criteria_proposed: 3 };
    expect(criteriaProgress(report).segments.map((segment) => segment.value)).toEqual([2, 0, 0]);
  });

  it("names where one criterion stands", () => {
    expect(criterionState(row("passed", true))).toBe("confirmed");
    expect(criterionState(row("escalated"))).toBe("waiting");
    expect(criterionState(row("failed"))).toBe("proposed");
    // Recording the decision confirms an automatic grade left unchanged.
    expect(criterionState(row("failed"), true)).toBe("confirmed");
    expect(criterionState(row("quota_exhausted"))).toBe("not_assessed");
    expect(criterionState(row("not_applicable"), true)).toBe("not_assessed");
  });
});

describe("level steps", () => {
  it("draws one step per point and marks the level reached", () => {
    const model = levelPointSteps({ name: "Proficient", ordinal: 3, points: 3, max_points: 4 })!;
    expect(model.steps.map((step) => step.reached)).toEqual([true, true, true, false]);
    expect(model.steps.map((step) => step.current)).toEqual([false, false, true, false]);
    expect(model.label).toBe("Proficient, 3 of 4 points");
  });

  it("keeps the words but draws no steps when points are not whole or the scale is long", () => {
    expect(levelPointSteps({ name: "Good", ordinal: 2, points: 2.5, max_points: 5 })).toEqual({ steps: [], label: "Good, 2.5 of 5 points" });
    expect(levelPointSteps({ name: "Good", ordinal: 2, points: 12, max_points: 20 })!.steps).toEqual([]);
    expect(levelPointSteps(null)).toBeNull();
    expect(levelPointSteps({ name: " ", ordinal: 1, points: 1, max_points: 4 })).toBeNull();
  });

  const LEVELS: RubricLevel[] = [
    { level: 3, name: "Proficient", descriptor: "", points: 3 },
    { level: 1, name: "Beginning", descriptor: "", points: 1 },
    { level: 2, name: "Developing", descriptor: "", points: 2 },
  ];

  it("lays the rubric's own levels lowest first and marks the named one", () => {
    const model = levelScaleSteps(LEVELS, "developing")!;
    expect(model.steps.map((step) => step.name)).toEqual(["Beginning", "Developing", "Proficient"]);
    expect(model.steps.map((step) => step.current)).toEqual([false, true, false]);
    expect(model.steps.map((step) => step.reached)).toEqual([true, true, false]);
    expect(model.label).toBe("Developing, level 2 of 3 (Beginning, Developing, Proficient)");
  });

  it("marks nothing when no level is recorded, and is absent for a criterion without levels", () => {
    const model = levelScaleSteps(LEVELS)!;
    expect(model.steps.some((step) => step.current || step.reached)).toBe(false);
    expect(model.label).toBe("3 levels: Beginning, Developing, Proficient");
    expect(levelScaleSteps([])).toBeNull();
    expect(levelScaleSteps(null)).toBeNull();
  });
});

describe("open findings by severity", () => {
  it("counts each open finding once, by its most serious location", () => {
    const flags = [
      flag({ id: 1, severity: "high", evidence_excerpt: "Same passage" }),
      flag({ id: 2, severity: "low", evidence_excerpt: "Same passage" }),
      flag({ id: 3, severity: "med", evidence_excerpt: "Another passage" }),
      flag({ id: 4, severity: "low", evidence_excerpt: "Third passage" }),
    ];
    expect(openFindingSeverity(flags)).toEqual({ high: 1, med: 1, low: 1 });
  });

  it("counts dismissed and confirmed findings too, so the number matches the list", () => {
    expect(openFindingSeverity([
      flag({ id: 1, severity: "high", overridden: true }),
      flag({ id: 2, severity: "med", evidence_excerpt: "B", finding_confirmed: true }),
    ])).toEqual({ high: 1, med: 1, low: 0 });
  });
});

describe("panel score sheets", () => {
  it("splits the assigned sheets into submitted, started and not started", () => {
    const model = panelProgress({ assigned: 3, submitted: 1, drafts: 1 });
    expect(model.segments.map((segment) => [segment.id, segment.value])).toEqual([["submitted", 1], ["draft", 1], ["not_started", 1]]);
    expect(model.spoken).toBe("1 of 3 score sheets submitted");
    expect(panelProgress({ assigned: 1, submitted: 1, drafts: 0 }).spoken).toBe("1 of 1 score sheet submitted");
  });

  it("never counts more sheets than were assigned", () => {
    expect(panelProgress({ assigned: 2, submitted: 3, drafts: 2 }).segments.map((segment) => segment.value)).toEqual([2, 0, 0]);
  });
});
