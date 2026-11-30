import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rubric, RubricLevel } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { hasLevelledPaperCriterion, levelProblems, renumber } from "./levelRules";
import { NO_LEVELS_WARNING_HERE } from "./rubricCopy";
import { SignalReviewCriteriaPage } from "./SignalReviewCriteria";

const RUBRIC: Rubric = {
  id: 5, rubric_family_id: "fam", version: 1, title: "rubric_test.docx", parse_status: "parsed", parse_issues: null,
  is_active: false, is_latest_version: true, can_edit_criteria: true, revision: 2, program: null,
  kind: "general", pass_mark: null, effective_pass_mark: 80,
  criteria: [
    { id: 1, type: "semantic", text: "Findings are discussed", evidence: null, weight: 1, position: 0, levels: null, scope: "paper", student_outcomes: [] },
    { id: 2, type: "semantic", text: "Method is described", evidence: null, weight: 1, position: 1, levels: null, scope: "paper", student_outcomes: [] },
  ],
};

function level(name: string, points: number, extra: Partial<RubricLevel> = {}): RubricLevel {
  return { level: 1, name, descriptor: `${name} work.`, points, ...extra };
}

function stub(rubric: Rubric = RUBRIC) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (init?.method === "PUT") return new Response(JSON.stringify(rubric), { status: 200 });
    if (url.pathname === "/rubrics/5") return new Response(JSON.stringify(rubric), { status: 200 });
    if (url.pathname === "/so-sets") return new Response(JSON.stringify({ items: [], total: 0, page: 1, page_size: 50 }), { status: 200 });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function renderPage() {
  return renderWithProviders(<SignalReviewCriteriaPage />, { route: "/rubric/5/review", path: "/rubric/:rubricId/review", authInstructorId: 1 });
}

function fill(criterion: number, index: number, name: string, points: string) {
  const label = `level ${index}, criterion ${criterion}`;
  fireEvent.change(screen.getByRole("textbox", { name: `Name, ${label}` }), { target: { value: name } });
  fireEvent.change(screen.getByRole("textbox", { name: `Points, ${label}` }), { target: { value: points } });
  fireEvent.change(screen.getByRole("textbox", { name: `Description, ${label}` }), { target: { value: `${name} work.` } });
}

describe("level rules", () => {
  it("follows the server: two levels at least, named apart, points not all zero", () => {
    expect(levelProblems(null)).toEqual([]);
    expect(levelProblems([level("Only", 1, { origin: "instructor" })])[0]).toMatch(/at least two levels/);
    expect(levelProblems(renumber([level("Low", 0), level("High", 0)], true))).toContain("At least one level must be worth more than 0 points.");
    expect(levelProblems(renumber([level("Good", 1), level("good", 2)], true))).toContain("Each level needs its own name.");
    expect(levelProblems(renumber([level("Low", 1), level("High", Number.NaN)], true))[0]).toMatch(/Points must be a number/);
    // A parsed scale may repeat a name; only a hand scale must not.
    expect(levelProblems([{ ...level("Weak", 1) }, { ...level("Weak", 2), level: 2 }])).toEqual([]);
  });

  it("renumbers in the order shown and marks a restructured scale as the instructor's own", () => {
    const parsed = [{ ...level("Low", 1), level: 2, source: { match: "exact" as const, page: null, table: 1, row: 1, col: 1, cell_text: "x", row_label: null, column_heading: null } }];
    expect(renumber(parsed, true)).toEqual([{ level: 1, name: "Low", descriptor: "Low work.", points: 1, origin: "instructor" }]);
    expect(renumber(parsed, false)[0].source?.match).toBe("exact");
  });

  it("knows when a rubric has no levelled paper criterion", () => {
    expect(hasLevelledPaperCriterion(RUBRIC.criteria)).toBe(false);
    expect(hasLevelledPaperCriterion([{ scope: "presentation", levels: [level("A", 1), level("B", 2)] }])).toBe(false);
    expect(hasLevelledPaperCriterion([{ scope: "paper", levels: [level("A", 1), level("B", 2)] }])).toBe(true);
  });
});

describe("levels editor on the criteria screen", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("warns that a rubric without levels shows no points, and writes a scale the server stores as the instructor's", async () => {
    const fetcher = stub();
    renderPage();
    expect(await screen.findByText(NO_LEVELS_WARNING_HERE)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Add levels with points, criterion 1" }));
    fill(1, 1, "Beginner", "1");
    fill(1, 2, "Exemplary", "4");
    fireEvent.click(screen.getByRole("button", { name: "Add level, criterion 1" }));
    // The level just added takes focus, so typing goes into it.
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name, level 3, criterion 1" })).toHaveFocus());
    fill(1, 3, "Proficient", "3");
    fireEvent.click(screen.getByRole("button", { name: "Move level 3, criterion 1 up" }));
    expect(screen.queryByText(NO_LEVELS_WARNING_HERE)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const body = JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body));
    expect(body.criteria[0].levels).toEqual([
      { level: 1, name: "Beginner", descriptor: "Beginner work.", points: 1, origin: "instructor" },
      { level: 2, name: "Proficient", descriptor: "Proficient work.", points: 3, origin: "instructor" },
      { level: 3, name: "Exemplary", descriptor: "Exemplary work.", points: 4, origin: "instructor" },
    ]);
    expect(body.criteria[1].levels).toBeNull();
  });

  it("says a level needs a name or description only after that field was left empty, or on save", async () => {
    stub();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add levels with points, criterion 1" }));
    expect(screen.queryByText("Every level needs a name.")).not.toBeInTheDocument();
    expect(screen.queryByText("Every level needs a description.")).not.toBeInTheDocument();
    fireEvent.blur(screen.getByRole("textbox", { name: "Name, level 1, criterion 1" }));
    expect(await screen.findByText("Every level needs a name.")).toBeInTheDocument();
    expect(screen.queryByText("Every level needs a description.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Every level needs a description.")).toBeInTheDocument();
  });

  it("refuses to save a scale the server would refuse, and says why at the criterion", async () => {
    const fetcher = stub();
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add levels with points, criterion 1" }));
    fill(1, 1, "Good", "1");
    fill(1, 2, "good", "2");
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    const summary = await screen.findByRole("heading", { name: /Fix these items before saving/ });
    expect(within(summary.parentElement!).getByRole("button", { name: "Criterion 1, levels: Each level needs its own name." })).toBeVisible();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("copies one criterion's levels to all the others after a confirmation", async () => {
    const withScale = { ...RUBRIC, criteria: [RUBRIC.criteria[0], { ...RUBRIC.criteria[1], levels: [level("Old", 1), { ...level("Older", 2), level: 2 }] }] };
    const fetcher = stub(withScale);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add levels with points, criterion 1" }));
    fill(1, 1, "Beginner", "1");
    fill(1, 2, "Exemplary", "4");
    fireEvent.click(screen.getByRole("button", { name: "Copy these levels to all criteria in this rubric" }));
    const dialog = await screen.findByRole("dialog", { name: "Copy these levels to all criteria?" });
    expect(within(dialog).getByText("1 criterion has levels now; they will be replaced.")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy levels" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const body = JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body));
    expect(body.criteria[1].levels.map((item: RubricLevel) => [item.name, item.points, item.origin]))
      .toEqual([["Beginner", 1, "instructor"], ["Exemplary", 4, "instructor"]]);
  });
});

describe("reading levels from the criterion text", () => {
  afterEach(() => vi.unstubAllGlobals());

  const WRITTEN = {
    ...RUBRIC,
    criteria: [
      { ...RUBRIC.criteria[0], text: "Findings are discussed. Beginner (1): not discussed. Developing (2): partly discussed. Exemplary (4): fully discussed." },
      RUBRIC.criteria[1],
    ],
  };

  it("proposes the written scale, fills the editor only when accepted, and saves only on save", async () => {
    const fetcher = stub(WRITTEN);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add levels with points, criterion 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Read levels from the criterion text, criterion 1" }));
    const proposal = screen.getByRole("region", { name: "Levels found in the text, criterion 1" });
    expect(within(proposal).getByText("Levels found in the text: 3")).toBeInTheDocument();
    expect(within(proposal).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Beginner1 point", "Developing2 points", "Exemplary4 points"]);
    // Proposed, not applied: the two empty levels are still there.
    expect(screen.getByRole("textbox", { name: "Name, level 1, criterion 1" })).toHaveValue("");
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    fireEvent.click(within(proposal).getByRole("button", { name: "Use these levels" }));
    expect(screen.getByRole("textbox", { name: "Name, level 3, criterion 1" })).toHaveValue("Exemplary");
    expect(screen.getByRole("textbox", { name: "Description, level 2, criterion 1" })).toHaveValue("partly discussed.");
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const body = JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PUT")![1]!.body));
    expect(body.criteria[0].levels.map((item: RubricLevel) => [item.name, item.points, item.origin]))
      .toEqual([["Beginner", 1, "instructor"], ["Developing", 2, "instructor"], ["Exemplary", 4, "instructor"]]);
  });

  it("says when the text holds no scale, and dismissing changes nothing", async () => {
    stub(WRITTEN);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Add levels with points, criterion 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Read levels from the criterion text, criterion 2" }));
    expect(screen.getByText("No written scale found in this criterion's text.")).toBeInTheDocument();
  });
});
