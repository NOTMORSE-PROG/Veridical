import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComparisonCriterionOut, ComparisonPanelistOut, PanelComparisonOut } from "../api/types";
import { buildProcessSteps, panelProcessFacts } from "../domain/processSteps";
import { renderWithProviders } from "../test/renderWithProviders";
import { routeFetch } from "../test/routeFetch";
import { agreementWords, comparisonCsv, dotStripLevels, isChanged, proposalText } from "./comparisonView";
import { PanelComparisonPage } from "./PanelComparisonPage";
import { initialsOf, uniqueInitials } from "./panelWords";

const REYES: ComparisonPanelistOut = { panelist_id: 11, display_name: "Prof. Reyes", on_panel: true, sheet_id: 101, state: "submitted", revision: 4, submitted_at: "2026-11-27T02:00:00Z" };
const SANTOS: ComparisonPanelistOut = { panelist_id: 12, display_name: "Prof. Santos", on_panel: true, sheet_id: 102, state: "submitted", revision: 2, submitted_at: "2026-11-27T03:00:00Z" };
const CRUZ: ComparisonPanelistOut = { panelist_id: 13, display_name: "Prof. Cruz", on_panel: true, sheet_id: 103, state: "draft", revision: 1, submitted_at: null };

function criterion(over: Partial<ComparisonCriterionOut>): ComparisonCriterionOut {
  return {
    criterion_id: 7, text: "Findings are discussed against prior literature", scope: "paper", max_points: 4,
    ai_proposal: { level_name: "Proficient", points: 3 }, instructor_level: null,
    entries: [
      { panelist_id: 11, sheet_id: 101, state: "submitted", level_name: "Exemplary", points: 4, override_reason: "Compares with two studies that disagree.", confirmed: true },
      { panelist_id: 12, sheet_id: 102, state: "submitted", level_name: "Beginning", points: 1, override_reason: "No comparison at all.", confirmed: true },
      { panelist_id: 13, sheet_id: 103, state: "draft", level_name: "Developing", points: 2, override_reason: "draft reason", confirmed: true },
    ],
    n_submitted: 2, mean_points: 2.5, spread: 3, disagreement: true, ...over,
  };
}

const AGREED = criterion({
  criterion_id: 8, text: "Method is justified",
  entries: [
    { panelist_id: 11, sheet_id: 101, state: "submitted", level_name: "Proficient", points: 3, override_reason: null, confirmed: true },
    { panelist_id: 12, sheet_id: 102, state: "submitted", level_name: "Proficient", points: 3, override_reason: null, confirmed: true },
  ],
  mean_points: 3, spread: 0, disagreement: false,
});

const DATA: PanelComparisonOut = {
  check_run_id: 5, group_id: 1, group_name: "Group Alpha", disagreement_spread_fraction: 0.25,
  panelists: [REYES, SANTOS, CRUZ],
  sections: [{
    rubric_id: 1, title: "Capstone Manuscript Format", position: 0, pass_mark: 80, max_points: 8,
    criteria: [criterion({}), AGREED],
    totals: [
      { panelist_id: 11, sheet_id: 101, state: "submitted", total_points: 7, max_points: 8, complete: true, meets_pass_mark: true },
      { panelist_id: 12, sheet_id: 102, state: "submitted", total_points: 4, max_points: 8, complete: true, meets_pass_mark: false },
      { panelist_id: 13, sheet_id: 103, state: "draft", total_points: 5, max_points: 8, complete: true, meets_pass_mark: null },
    ],
    panel_mean_total: 5.5, meets_pass_mark_by_panel_mean: null,
  }],
};

describe("comparison maths in words (V-109)", () => {
  it("states agreement from the server's spread, never its own percentage", () => {
    expect(agreementWords(criterion({}))).toBe("3 points apart");
    expect(agreementWords(AGREED)).toBe("Same level");
    expect(agreementWords(criterion({ n_submitted: 1, spread: null }))).toBe("One sheet so far");
    expect(agreementWords(criterion({ n_submitted: 0, spread: null }))).toBe("No sheet in yet");
    expect(agreementWords(criterion({ spread: 1 }))).toBe("1 point apart");
  });

  it("marks a level as changed only against the AI proposal, and draws only submitted levels", () => {
    const row = criterion({});
    expect(isChanged(row, row.entries[0])).toBe(true);
    expect(isChanged(AGREED, AGREED.entries[0])).toBe(false);
    expect(dotStripLevels(row, DATA.panelists)).toEqual(["Beginning", "Proficient", "Exemplary"]);
  });

  it("marks a suggestion the system was not sure about, and never counts a different level as a change", () => {
    const unsure = criterion({ ai_proposal: { level_name: "Developing", points: 2, confidence: "unsure" } });
    expect(proposalText(unsure, (level, pts) => `${level}, ${pts}`)).toBe("Developing, 2 (system not sure)");
    expect(proposalText(criterion({}), (level, pts) => `${level}, ${pts}`)).toBe("Proficient, 3");
    expect(proposalText(criterion({ ai_proposal: null }), (level, pts) => `${level}, ${pts}`)).toBe("None");
    expect(isChanged(unsure, { panelist_id: 11, sheet_id: 101, state: "submitted", level_name: "Exemplary", points: 4, override_reason: null, confirmed: true })).toBe(false);
  });

  it("leaves titles out of initials and tells two same initials apart", () => {
    expect(initialsOf("Prof. Ana Cruz")).toBe("AC");
    expect(initialsOf("Dr Jose Rizal")).toBe("JR");
    expect(initialsOf("Engr. Maria Santos")).toBe("MS");
    expect(initialsOf("Prof.")).toBe("P");
    expect(uniqueInitials(["Prof. Ana Cruz", "Ms. Alma Cortez", "Dr. Ben Reyes"])).toEqual(["AC", "AC2", "BR"]);
  });

  it("exports the table with drafts as Not in yet and pass marks in points", () => {
    const csv = comparisonCsv(DATA.sections[0], DATA.panelists);
    expect(csv.split("\r\n")[0]).toBe("Criterion,Scope,AI suggestion,Your level,Prof. Reyes,Prof. Santos,Prof. Cruz,Mean points,Agreement");
    expect(csv).toContain("Not in yet");
    expect(csv).toContain("Pass mark: 80 out of 100 (6.4 of 8 points)");
    expect(csv).not.toContain("%");
    expect(csv).not.toContain("draft reason");
  });
});

describe("panel comparison screen (V-109, 4.15)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function renderPage(extra: Record<string, unknown> = {}) {
    const stubbed = routeFetch({ "/check-runs/5/panel": DATA, "/check-runs/5/report": [404, { error: { code: "not_found", message: "x" } }], ...extra });
    vi.stubGlobal("fetch", stubbed.fetcher);
    renderWithProviders(<PanelComparisonPage />, { route: "/panel/checks/5", path: "/panel/checks/:checkRunId", authInstructorId: 1 });
    return stubbed.requests;
  }

  it("lines up each panelist, marks disagreement in words, and keeps drafts out", async () => {
    renderPage();
    const table = await screen.findByRole("table");
    expect(screen.getByText("Check 5 · 2 of 3 score sheets submitted")).toBeInTheDocument();
    const rows = within(table).getAllByRole("row");
    const disagree = rows.find((row) => row.textContent?.includes("Findings are discussed"))!;
    expect(disagree).toHaveClass("signal-comparison-table__row--disagree");
    expect(within(disagree).getByText(/Disagreement: 3 points apart/)).toBeInTheDocument();
    expect(within(disagree).getByText("Not in yet")).toBeInTheDocument();
    expect(within(disagree).queryByText(/Developing/)).not.toBeInTheDocument();
    expect(within(disagree).getByText("2.5")).toBeInTheDocument();
    const agreed = rows.find((row) => row.textContent?.includes("Method is justified"))!;
    expect(within(agreed).getByText("Same level")).toBeInTheDocument();
    expect(table).toHaveTextContent("7 of 8");
    expect(table).toHaveTextContent("5.5 of 8");
    expect(table).toHaveTextContent("Pass mark: 80 out of 100 (6.4 of 8 points)");
    expect(table).not.toHaveTextContent("%");
  });

  it("draws each sheet's points and the mean against the pass mark, and keeps a draft's points out", async () => {
    renderPage();
    const bars = (await screen.findByRole("heading", { name: "Points against the pass mark" })).closest("section") as HTMLElement;
    const rows = within(bars).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector(".signal-vis-track__text")?.textContent)).toEqual([
      "7 of 8 points, pass mark met",
      "4 of 8 points, below the pass mark",
      "Not in yet",
      "5.5 of 8 points, waiting for every sheet",
    ]);
    // Every tick sits at the rubric's pass mark; a sheet not in has no fill at all.
    for (const row of rows) expect(row.querySelector(".signal-vis-track__tick")).toHaveAttribute("x1", "80%");
    expect(rows[0].querySelector(".signal-vis-track__fill")).toHaveAttribute("width", "87.5%");
    expect(rows[2].querySelector(".signal-vis-track__fill")).toBeNull();
    expect(bars).not.toHaveTextContent("%");
    // The reading notes are one click away, not printed under the table.
    expect(screen.getByText(/Disagreement means the submitted points are further apart/)).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "How to read this table" }));
    expect(screen.getByText(/Disagreement means the submitted points are further apart/)).toBeVisible();
  });

  it("opens a changed level's reason from its cell", async () => {
    renderPage();
    const cell = (await screen.findAllByRole("button", { name: /changed from the suggestion/ }))[0];
    expect(cell).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(cell);
    expect(screen.getByText("Changed from Proficient to Exemplary.")).toBeInTheDocument();
    expect(screen.getByText("Compares with two studies that disagree.")).toBeInTheDocument();
  });

  it("filters to disagreements", async () => {
    renderPage();
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show only where panelists disagree" }));
    expect(screen.queryByText(/Method is justified/)).not.toBeInTheDocument();
  });

  it("reopens a submitted sheet only after confirming", async () => {
    const requests = renderPage({ "POST /check-runs/5/panel/sheets/101/reopen": { ...REYES, state: "reopened" } });
    const reopen = await screen.findByRole("button", { name: "Reopen Prof. Reyes's sheet" });
    // The action sits with the sheet's totals, not in the column head.
    expect(reopen.closest("tfoot")).not.toBeNull();
    fireEvent.click(reopen);
    const dialog = await screen.findByRole("dialog", { name: "Reopen Prof. Reyes's score sheet?" });
    expect(within(dialog).getByRole("button", { name: "Keep it submitted" })).toHaveFocus();
    expect(requests.some((request) => request.method === "POST")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Reopen this sheet" }));
    await waitFor(() => expect(requests.find((request) => request.method === "POST")?.body).toEqual({ expected_revision: 4 }));
    expect(await screen.findByText("Prof. Reyes's score sheet was reopened.")).toBeInTheDocument();
  });

  it("says when nobody is on the group's panel", async () => {
    renderPage({ "/check-runs/5/panel": { ...DATA, panelists: [], sections: [] } });
    expect(await screen.findByText("No panelists are assigned to this group")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Panel" })).toHaveAttribute("href", "/panel");
  });
});

describe("Panel step of the process stepper (V-109)", () => {
  function panelStep(summary: Parameters<typeof panelProcessFacts>[0], pendingCriteria = 0) {
    return buildProcessSteps({
      rubric: { confirmed: true }, manuscript: { state: "ready" }, check: { status: "done" },
      review: { pendingCriteria, openFindings: 0 }, panel: panelProcessFacts(summary, 5), result: { decision: null },
    }).find((step) => step.id === "panel")!;
  }

  it("says there is no panel yet without anyone on it", () => {
    expect(panelStep(null)).toMatchObject({ state: "not_needed", status: "No panel yet" });
    expect(panelStep({ assigned: 0, submitted: 0, drafts: 0, sections: [] }).status).toBe("No panel yet");
  });

  it("uses the same words whether review is finished or not", () => {
    // Behind review the step waits, but still says how many sheets are in.
    expect(panelStep({ assigned: 3, submitted: 2, drafts: 1, sections: [] }, 2)).toMatchObject({ state: "waiting", status: "Waiting for sheets (2 of 3 in)" });
    expect(panelStep({ assigned: 3, submitted: 2, drafts: 1, sections: [] })).toMatchObject({ state: "current", status: "Waiting for sheets (2 of 3 in)", href: "/panel/checks/5" });
    expect(panelStep({ assigned: 3, submitted: 3, drafts: 0, sections: [] })).toMatchObject({ state: "done", status: "All sheets in" });
  });
});
