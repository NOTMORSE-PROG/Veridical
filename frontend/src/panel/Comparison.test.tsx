import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComparisonCriterionOut, ComparisonPanelistOut, PanelComparisonOut } from "../api/types";
import { buildProcessSteps, panelProcessFacts } from "../domain/processSteps";
import { renderWithProviders } from "../test/renderWithProviders";
import { routeFetch } from "../test/routeFetch";
import { agreementLook, agreementText, agreementWords, commentCounts, comparisonCsv, disagreementLimit, dotStripLevels, isChanged, proposalText } from "./comparisonView";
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

  it("says on the row why one spread is a disagreement and the same spread elsewhere is not", () => {
    // One point apart on a 2-point criterion is over a quarter of its points;
    // on a 4-point criterion it is exactly the limit, which is allowed.
    const small = criterion({ max_points: 2, spread: 1, disagreement: true });
    const large = criterion({ max_points: 4, spread: 1, disagreement: false });
    expect(disagreementLimit(small, 0.25)).toBe(0.5);
    expect(agreementLook(small, 0.25)).toEqual({ kind: "disagree", word: "Disagree", detail: "1 point apart, more than the 0.5 points allowed on a 2-point criterion" });
    expect(agreementLook(large, 0.25)).toEqual({ kind: "within", word: "Within limit", detail: "1 point apart, within the 1 point allowed on a 4-point criterion" });
    expect(agreementLook(AGREED, 0.25)).toEqual({ kind: "same", word: "Same level", detail: null });
    expect(agreementLook(criterion({ n_submitted: 1, spread: null }), 0.25).kind).toBe("waiting");
    expect(agreementText(small, 0.25)).toBe("Disagree: 1 point apart, more than the 0.5 points allowed on a 2-point criterion");
    // The flag stays the server's: the words follow it, never a local guess.
    expect(agreementLook(criterion({ max_points: 4, spread: 1, disagreement: true }), 0.25).kind).toBe("disagree");
  });

  it("counts comments by their author's account and skips a removed author", () => {
    const counts = commentCounts([{ author: { id: 11 } }, { author: { id: 11 } }, { author: { id: 12 } }, { author: { id: null } }]);
    expect(counts.get(11)).toBe(2);
    expect(counts.get(12)).toBe(1);
    expect(counts.size).toBe(2);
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
    const csv = comparisonCsv(DATA.sections[0], DATA.panelists, DATA.disagreement_spread_fraction);
    expect(csv.split("\r\n")[0]).toBe("Criterion,Scope,AI suggestion,Prof. Reyes,Prof. Santos,Prof. Cruz,Mean points,Agreement");
    expect(csv).toContain("Disagree: 3 points apart");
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
    // The row header holds the criterion and nothing else, so it stays short when read out.
    const criterionCell = within(disagree).getByRole("rowheader");
    expect(criterionCell).toHaveTextContent(/^\d+\. Findings are discussed/);
    expect(within(criterionCell).queryByText("Disagree")).toBeNull();
    // The agreement and its dot strip sit right under it, in the same sticky column, tied to that header.
    const agreement = disagree.nextElementSibling as HTMLElement;
    expect(agreement).toHaveClass("signal-comparison-table__agreement-row", "signal-comparison-table__row--disagree");
    const agreementCell = agreement.querySelector("td")!;
    expect(agreementCell).toHaveAttribute("headers", criterionCell.id);
    expect(within(agreementCell).getByText("Disagree")).toBeInTheDocument();
    expect(within(agreementCell).getByText("3 points apart, more than the 1 point allowed on a 4-point criterion")).toBeInTheDocument();
    expect(agreementCell.querySelector(".signal-chart-dotstrip")).not.toBeNull();
    // The strip's one text equivalent names panelists in full, not by initials.
    expect(agreementCell.querySelector(".signal-chart-sr-only")).toHaveTextContent(/Prof\. Reyes/);
    expect(within(table).queryByRole("columnheader", { name: /Your level/ })).not.toBeInTheDocument();
    expect(within(disagree).getByText("Not in yet")).toBeInTheDocument();
    expect(within(disagree).queryByText(/Developing/)).not.toBeInTheDocument();
    expect(within(disagree).getByText("2.5")).toBeInTheDocument();
    const agreed = rows.find((row) => row.textContent?.includes("Method is justified"))!;
    expect(within(agreed.nextElementSibling as HTMLElement).getByText("Same level")).toBeInTheDocument();
    // The mean column stays pinned to the right edge.
    expect(within(table).getByRole("columnheader", { name: "Mean" })).toHaveClass("signal-comparison-table__mean");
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

  it("shows each panelist's comment count with a way to the comments", async () => {
    const comment = (id: number) => ({
      id, check_run_id: 5, author: { id: 11, display_name: "Prof. Reyes", role: "panelist" }, is_mine: false, page: 1,
      anchor: { kind: "pdf_region", page: 1, rects: [] }, quote_verified: false, body: "a", created_at: "2026-11-28T00:00:00Z", edited_at: null, edited: false,
    });
    renderPage({ "/check-runs/5/comments": { items: [comment(1), comment(2)], total: 2, page: 1, page_size: 200 } });
    const link = await screen.findByRole("link", { name: "2 comments by Prof. Reyes, open the comments" });
    // It opens the comments filtered to that panelist's account.
    expect(link).toHaveAttribute("href", "/report/5/document?comments=1&pane=review&author=11");
    expect(screen.getAllByText("No comments")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Read comments (2)" })).toHaveAttribute("href", "/report/5/document?comments=1&pane=review");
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
    const reopen = await screen.findByRole("button", { name: "Let Prof. Reyes revise their sheet" });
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

  it("says before reopening that the answers stay and the panelist is not told automatically", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Let Prof. Reyes revise their sheet" }));
    const dialog = await screen.findByRole("dialog", { name: "Reopen Prof. Reyes's score sheet?" });
    expect(within(dialog).getByText("Prof. Reyes's levels and reasons stay on the sheet. They change what is needed and submit it again.")).toBeInTheDocument();
    expect(within(dialog).getByText(/VERIDICAL does not notify Prof\. Reyes\. Tell them yourself/)).toBeInTheDocument();
  });

  it("marks a reopened sheet's column as reopened, not as never started", async () => {
    const reopened = { ...CRUZ, state: "reopened" as const };
    renderPage({ "/check-runs/5/panel": { ...DATA, panelists: [REYES, SANTOS, reopened] } });
    const table = await screen.findByRole("table");
    const head = within(table).getByRole("columnheader", { name: /Prof\. Cruz/ });
    expect(within(head).getByText("Reopened")).toBeInTheDocument();
    expect(head).toHaveTextContent("Back with the panelist");
    expect(within(table).getAllByText("Reopened, not in yet").length).toBeGreaterThan(0);
    expect(within(table).queryByText("Not in yet")).toBeNull();
  });

  it("draws a mean of only some sheets as provisional, in words and shape", async () => {
    renderPage();
    const bars = (await screen.findByRole("heading", { name: "Points against the pass mark" })).closest("section") as HTMLElement;
    const mean = within(bars).getAllByRole("listitem").at(-1)!;
    expect(within(mean).getByText("Provisional: 2 of 3 sheets")).toBeInTheDocument();
    expect(mean.querySelector(".signal-vis-track")).toHaveClass("signal-vis-track--provisional");
    // A sheet's own bar is final and keeps the solid fill.
    expect(within(bars).getAllByRole("listitem")[0].querySelector(".signal-vis-track")).not.toHaveClass("signal-vis-track--provisional");
  });

  it("drops the provisional mark once every sheet is in", async () => {
    renderPage({ "/check-runs/5/panel": { ...DATA, panelists: [REYES, SANTOS], sections: [{ ...DATA.sections[0], meets_pass_mark_by_panel_mean: false }] } });
    const bars = (await screen.findByRole("heading", { name: "Points against the pass mark" })).closest("section") as HTMLElement;
    expect(within(bars).queryByText(/Provisional/)).toBeNull();
    expect(bars.querySelector(".signal-vis-track--provisional")).toBeNull();
  });

  it("says the table scrolls sideways when its columns do not fit, and keeps it keyboard reachable", async () => {
    const wide = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(1400);
    const shown = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    try {
      renderPage();
      const region = await screen.findByRole("region", { name: "Panel comparison table" });
      expect(region).toHaveAttribute("tabindex", "0");
      expect(region).toHaveAttribute("data-overflow", "true");
      const note = screen.getByText("More columns: scroll sideways, or focus the table and use the arrow keys");
      expect(region).toHaveAttribute("aria-describedby", note.id);
    } finally {
      wide.mockRestore();
      shown.mockRestore();
    }
  });

  it("shows no scroll note when the table fits", async () => {
    renderPage();
    const region = await screen.findByRole("region", { name: "Panel comparison table" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).not.toHaveAttribute("data-overflow");
    expect(screen.queryByText(/scroll sideways/)).toBeNull();
  });

  it("shows the chair and leaves sheets reopenable while no result is recorded", async () => {
    renderPage({ "/check-runs/5/panel": { ...DATA, chair: { panelist_id: 1, display_name: "Prof. Reyes", deactivated: false }, result: null } });
    await screen.findByRole("table");
    expect(screen.getByText("Chair: Prof. Reyes")).toBeVisible();
    expect(screen.getByText("No result recorded yet")).toBeVisible();
    const reopen = screen.getAllByRole("button", { name: /^Let .* revise their sheet$/ });
    expect(reopen.length).toBeGreaterThan(0);
    for (const button of reopen) expect(button).toBeEnabled();
  });

  it("locks sheet reopening once the chair has recorded a result, and says why", async () => {
    renderPage({ "/check-runs/5/panel": { ...DATA,
      chair: { panelist_id: 1, display_name: "Prof. Reyes", deactivated: false },
      result: { decision: "approved", note: null, recorded_by_name: "Prof. Reyes", recorded_by_role: "panel_chair", recorded_at: "2026-12-02T08:00:00Z", missing_sheets: [] } } });
    await screen.findByRole("table");
    expect(screen.getByText("Result: Approved for defense")).toBeVisible();
    expect(screen.getByText(/Recorded by Prof\. Reyes \(panel chair\)/)).toBeVisible();
    const reopen = screen.getAllByRole("button", { name: /^Let .* revise their sheet$/ });
    expect(reopen.length).toBeGreaterThan(0);
    for (const button of reopen) expect(button).toBeDisabled();
    expect(screen.getByText(/cannot be reopened for revision/)).toBeVisible();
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
    expect(panelStep(null)).toMatchObject({ state: "current", status: "Assign a panel" });
    expect(panelStep({ assigned: 0, submitted: 0, drafts: 0, sections: [] }).status).toBe("Assign a panel");
  });

  it("says how many sheets are in, whatever the system still has open", () => {
    expect(panelStep({ assigned: 3, submitted: 2, drafts: 1, sections: [] }, 2)).toMatchObject({ state: "current", status: "Waiting for sheets (2 of 3 in)" });
    expect(panelStep({ assigned: 3, submitted: 2, drafts: 1, sections: [] })).toMatchObject({ state: "current", status: "Waiting for sheets (2 of 3 in)", href: "/panel/checks/5" });
    expect(panelStep({ assigned: 3, submitted: 3, drafts: 0, sections: [] })).toMatchObject({ state: "done", status: "All sheets in" });
  });
});
