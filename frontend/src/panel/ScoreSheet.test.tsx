import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelSheetOut, SheetEntryOut } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { apiError, routeFetch } from "../test/routeFetch";
import { ScoreSheetPage } from "./ScoreSheetPage";

vi.mock("../document/PdfPane", () => ({ PdfPane: () => <div>PDF source</div> }));
import { blockingReason, blockingReasons, confirmedPoints, progressSentence, rowState, sheetProgress, submitSummary, submitSummaryLines } from "./sheetLogic";

const LEVELS = [
  { level: 4, name: "Exemplary", descriptor: "Complete.", points: 4 },
  { level: 3, name: "Proficient", descriptor: "Minor gaps.", points: 3 },
  { level: 2, name: "Developing", descriptor: "Parts missing.", points: 2 },
  { level: 1, name: "Beginning", descriptor: "Not yet.", points: 1 },
];

function entry(id: number, over: Partial<SheetEntryOut> = {}): SheetEntryOut {
  return {
    criterion_id: id, text: `Criterion text ${id}`, scope: "paper", levels: LEVELS, max_points: 4,
    ai_level_name: "Proficient", ai_points: 3,
    ai_snapshot: {
      reasoning: "Compares three findings with cited work.",
      evidence: [{ quote: "As Reyes (2021) found", anchor: "page 4" }],
      level: { name: "Proficient", ordinal: 3, points: 3, descriptor: "Minor gaps." },
      ai_suggestion: { level_rationale: "x", next_level_gap: "No comparison with studies that disagree.", raise_actions: ["Compare with a study that disagrees."], for_level: "Proficient" },
    },
    level_name: "Proficient", points: 3, override_reason: null, confirmed: false, confirmed_at: null,
    overrides_suggestion: false, updated_at: "2026-11-28T07:00:00Z", ...over,
  };
}

function sheet(entries: SheetEntryOut[], over: Partial<PanelSheetOut> = {}): PanelSheetOut {
  const unconfirmed = entries.filter((row) => row.level_name !== null && !row.confirmed).length;
  const empty = entries.filter((row) => row.level_name === null).length;
  return {
    sheet_id: 7, check_run_id: 5, status: "draft", revision: 3, submitted_at: null, reopened_at: null, editable: true,
    n_entries: entries.length, n_empty: empty, n_unconfirmed: unconfirmed,
    sections: [{ rubric_id: 1, title: "Capstone Manuscript Format", position: 0, pass_mark: 75, max_points: entries.length * 4,
      total_points: entries.reduce((sum, row) => sum + (row.points ?? 0), 0), n_empty: empty, n_unconfirmed: unconfirmed, entries }],
    ...over,
  };
}

const PRESENTATION = entry(3, { scope: "presentation", ai_level_name: null, ai_points: null, ai_snapshot: null, level_name: null, points: null });
const REPORT = {
  withheld_until_submitted: true,
  report: { check_run_id: 5, manuscript_group_label: "Group Alpha", manuscript_original_filename: "alpha.pdf", rubric_title: "R", llm_mode: "fake", results: [],
    rubric_sections: [{ title: "Capstone Manuscript Format", kind: "general", position: 0, counts_toward_readiness: true, max_points: 12, pass_mark: 75,
      n_levelled: 3, pending_presentation_points: 0, n_presentation_criteria: 1, is_current: true, needs_review: false, achieved_points: null,
      criteria: [{ criterion_id: 1, text: "Criterion text 1", type: "semantic", weight_importance: "high", kind: "semantic", basis: null, anchor: null, reasoning: null, reason: null, evidence: [], level: null }] }] },
  flags: [], finding_details: [],
};
const VIEWER = { manuscript_id: 1, original_filename: "alpha.pdf", source_format: "pdf", available: false, unavailable_reason: "Not stored in this test.", purged_at: null, page_count: null, regions: [] };

function renderSheet(routes: Record<string, unknown>) {
  const stubbed = routeFetch({
    "/panel/check-runs/5/report": REPORT,
    "/panel/check-runs/5/document": VIEWER,
    "/panel/check-runs/5/comments": { items: [], total: 0, page: 1, page_size: 200 },
    ...routes,
  });
  vi.stubGlobal("fetch", stubbed.fetcher);
  renderWithProviders(<ScoreSheetPage />, { route: "/my-sheets/5", path: "/my-sheets/:checkRunId", authInstructorId: 9 });
  return stubbed.requests;
}

describe("score sheet rules (V-109)", () => {
  it("names each row's state from the sheet and any unsaved change", () => {
    expect(rowState(entry(1))).toBe("suggested");
    expect(rowState(entry(1, { confirmed: true }))).toBe("kept");
    expect(rowState(entry(1, { level_name: "Developing", confirmed: true, override_reason: "r" }))).toBe("changed");
    expect(rowState(entry(1), { level: "Developing", reason: "" })).toBe("changing");
    expect(rowState(PRESENTATION)).toBe("empty");
    expect(rowState({ ...PRESENTATION, level_name: "Exemplary", confirmed: true })).toBe("scored");
  });

  it("names every kind of row that still blocks submitting, each with its count and first row", () => {
    const noSuggestion = entry(4, { ai_level_name: null, ai_points: null, ai_snapshot: null, level_name: null, points: null });
    const data = sheet([entry(1), entry(2, { confirmed: true }), noSuggestion, PRESENTATION]);
    expect(blockingReasons(data, new Map(), false)).toEqual([
      { text: "1 paper criterion still needs your score.", criterionId: 4 },
      { text: "1 suggestion is not confirmed yet.", criterionId: 1 },
      { text: "1 presentation criterion still needs a score.", criterionId: 3 },
    ]);
    expect(progressSentence(sheetProgress(data, new Map()))).toBe(
      "1 of 4 scored. 1 paper criterion needs your score. 1 suggestion is not confirmed yet. 1 presentation criterion needs your score.");
    const scored = sheet([entry(1), entry(2, { confirmed: true }), { ...PRESENTATION, level_name: "Proficient", points: 3, confirmed: true }]);
    expect(blockingReason(scored, new Map(), false)).toEqual({ text: "1 suggestion is not confirmed yet.", criterionId: 1 });
    expect(blockingReason(scored, new Map([[2, { level: "Beginning", reason: "" }]]), false)?.text).toBe("1 changed level needs a reason.");
    expect(blockingReason(scored, new Map(), true)?.text).toBe("Some changes are not saved yet.");
    const done = sheet([entry(1, { confirmed: true }), { ...PRESENTATION, level_name: "Proficient", points: 3, confirmed: true }]);
    expect(blockingReason(done, new Map(), false)).toBeNull();
    expect(sheetProgress(done, new Map())).toMatchObject({ total: 2, scored: 2, acceptable: 0 });
    const chosenRow = entry(5, { ai_level_name: null, ai_points: null, ai_snapshot: null, level_name: "Beginning", points: 1, confirmed: true });
    expect(submitSummary(sheet([entry(1, { confirmed: true }), entry(2, { level_name: "Exemplary", confirmed: true }), chosenRow])))
      .toEqual({ accepted: 1, acceptedUnsure: 0, changed: 1, chosen: 1, presentation: 0 });
  });

  it("counts as the panelist's points only rows they confirmed", () => {
    expect(confirmedPoints([entry(1), entry(2, { confirmed: true, points: 4, level_name: "Exemplary" })], new Map())).toBe(4);
    expect(confirmedPoints([entry(2, { confirmed: true })], new Map([[2, { level: "Beginning", reason: "" }]]))).toBe(0);
  });

  it("never counts presentation rows as rows accept-all would confirm", () => {
    expect(sheetProgress(sheet([entry(1), entry(2), PRESENTATION]), new Map()).acceptable).toBe(2);
  });

  it("leaves unsure suggestions out of accept-all and the accepted count", () => {
    const unsure = entry(2, { ai_confidence: "unsure", level_name: null, points: null });
    const progress = sheetProgress(sheet([entry(1), unsure, PRESENTATION]), new Map());
    expect(progress.acceptable).toBe(1);
    expect(progress.unsureOpen).toBe(1);
    expect(rowState(unsure)).toBe("empty");
    expect(rowState({ ...unsure, level_name: "Proficient", confirmed: true })).toBe("used");
    expect(rowState({ ...unsure, level_name: "Exemplary", confirmed: true })).toBe("scored");
    const done = sheet([{ ...unsure, level_name: "Exemplary", points: 4, confirmed: true }]);
    // A different level from an unsure suggestion is a level chosen instead of it, never "no suggestion".
    expect(submitSummary(done)).toMatchObject({ accepted: 0, acceptedUnsure: 0, changed: 1, chosen: 0 });
  });

  it("counts an unsure suggestion the panelist used as accepted, and says it was unsure", () => {
    // Two "Use this suggestion" clicks on unsure rows and one different level.
    const unsure = (id: number) => entry(id, { ai_confidence: "unsure", ai_level_name: "Developing", ai_points: 2, level_name: "Developing", points: 2, confirmed: true });
    const counts = submitSummary(sheet([unsure(1), unsure(2), { ...unsure(4), level_name: "Exemplary", points: 4 }]));
    expect(counts).toEqual({ accepted: 2, acceptedUnsure: 2, changed: 1, chosen: 0, presentation: 0 });
    expect(submitSummaryLines(counts)).toEqual(["2 suggestions accepted (2 where the system was not sure)", "1 level you chose instead of the suggestion"]);
    expect(submitSummaryLines({ accepted: 1, acceptedUnsure: 1, changed: 0, chosen: 1, presentation: 2 })).toEqual([
      "1 suggestion accepted (the system was not sure)", "0 levels you chose instead of the suggestion",
      "1 level you chose where there was no suggestion", "2 presentation criteria scored",
    ]);
  });
});

/** The submit bar keeps what is missing behind one button. */
function openWhatIsLeft() {
  fireEvent.click(screen.getByRole("button", { name: /left, show what is left before you can submit/ }));
}

describe("score sheet screen (V-109, 4.14)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("labels the suggestion as a suggestion and asks before accepting every remaining one", async () => {
    const after = sheet([entry(1, { confirmed: true }), entry(2, { confirmed: true }), PRESENTATION], { revision: 4 });
    const requests = renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), entry(2), PRESENTATION]), "POST /panel/check-runs/5/sheet/accept-all": after });
    expect(await screen.findAllByText("System sure")).toHaveLength(2);
    expect(screen.getAllByText("To confirm: the suggested level is filled in, but not confirmed by you yet.")).toHaveLength(2);
    expect(screen.getByText("Score this from the defense. No suggestion is given.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept 2 remaining suggestions" }));
    const confirm = screen.getByRole("group", { name: "Accept the remaining suggestions" });
    expect(within(confirm).getByText(/Keep the suggested level for 2 paper criteria you have not reviewed yet/)).toBeInTheDocument();
    expect(requests.some((request) => request.path.endsWith("/accept-all"))).toBe(false);
    fireEvent.click(within(confirm).getByRole("button", { name: "Accept 2 suggestions" }));
    await waitFor(() => expect(screen.getAllByText("Confirmed: you kept the suggested level.")).toHaveLength(2));
    expect(requests.find((request) => request.path.endsWith("/accept-all"))?.body).toEqual({ expected_revision: 3 });
  });

  it("shows the panelist's own points apart from a total that includes unconfirmed suggestions", async () => {
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), entry(2, { confirmed: true, level_name: "Exemplary", points: 4 }), PRESENTATION]) });
    await screen.findAllByText("System sure");
    const points = document.querySelector(".signal-score-sheet__points")!;
    expect(points).toHaveTextContent("Your points so far: 4 of 12 (including presentation criteria)");
    expect(points).toHaveTextContent("With the suggestion you have not confirmed yet: 7 of 12");
    expect(screen.getByText(/1 of 3 scored\. 1 suggestion is not confirmed yet\. 1 presentation criterion needs your score\./)).toBeInTheDocument();
    openWhatIsLeft();
    expect(screen.getByRole("button", { name: "1 suggestion is not confirmed yet." })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 presentation criterion still needs a score." })).toBeInTheDocument();
  });

  it("names unconfirmed report points as such and gives them no pass-mark position", async () => {
    renderSheet({
      "/panel/check-runs/5/sheet": sheet([entry(1, { confirmed: true })], { status: "submitted", editable: false, submitted_at: "2026-11-28T08:00:00Z" }),
      "/panel/check-runs/5/report": { ...REPORT, withheld_until_submitted: false, report: { ...REPORT.report, rubric_sections: [{
        ...REPORT.report.rubric_sections[0], achieved_points: 7, max_points: 8, rating_basis: "automatic", meets_pass_mark: null,
        rating_basis_label: "Suggested points from automatic grades, not yet confirmed by the instructor",
      }] } },
    });
    fireEvent.click(await screen.findByRole("button", { name: "The instructor's report for this manuscript (read only)" }));
    const report = (await screen.findByRole("heading", { name: "Capstone Manuscript Format", level: 4 })).closest("section") as HTMLElement;
    expect(within(report).getByText("Instructor's report, not yet confirmed")).toBeInTheDocument();
    expect(within(report).getByText("Report: 7 of 8 points, not yet confirmed")).toBeInTheDocument();
    expect(report).not.toHaveTextContent(/Report: 7 of 8 points, (above|below|at) the pass mark/);
    // The sheet's own points still say where they sit.
    expect(within(report).getByText("You: 3 of 4 points, at the pass mark")).toBeInTheDocument();
  });

  it("labels the report's points as paper only once recorded grades show", async () => {
    renderSheet({
      "/panel/check-runs/5/sheet": sheet([entry(1, { confirmed: true })], { status: "submitted", editable: false, submitted_at: "2026-11-28T08:00:00Z" }),
      "/panel/check-runs/5/report": { ...REPORT, withheld_until_submitted: false, report: { ...REPORT.report, rubric_sections: [{ ...REPORT.report.rubric_sections[0], achieved_points: 7, max_points: 8 }] } },
    });
    fireEvent.click(await screen.findByRole("button", { name: "The instructor's report for this manuscript (read only)" }));
    const report = (await screen.findByRole("heading", { name: "Capstone Manuscript Format", level: 4 })).closest("section") as HTMLElement;
    // Whose numbers are whose, each against the pass mark, in words beside the bar.
    expect(within(report).getByText("Instructor's report")).toBeInTheDocument();
    expect(within(report).getByText("Report: 7 of 8 points, above the pass mark")).toBeInTheDocument();
    expect(within(report).getByText("Your sheet")).toBeInTheDocument();
    expect(within(report).getByText("You: 3 of 4 points, at the pass mark")).toBeInTheDocument();
    expect(within(report).getByText("Report: paper criteria only")).toBeInTheDocument();
    // A criterion with no recorded level says so instead of leaving a blank.
    expect(within(report).getByText("Report: no level recorded yet")).toBeInTheDocument();
    expect(within(report).getByText(/You: Proficient · 3 of 4/)).toBeInTheDocument();
    expect(report).not.toHaveTextContent("%");
  });

  it("requires a reason before a changed level is saved", async () => {
    const changed = sheet([entry(1, { level_name: "Developing", points: 2, confirmed: true, override_reason: "Cites but does not compare.", overrides_suggestion: true }), PRESENTATION], { revision: 4 });
    const requests = renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), PRESENTATION]), "PUT /panel/check-runs/5/sheet/entries/1": changed });
    await screen.findAllByText("System sure");
    const picker = screen.getAllByRole("group").find((group) => group.textContent?.startsWith("Your level for criterion 1"))!;
    fireEvent.click(within(picker).getByRole("radio", { name: /Developing/ }));
    expect(screen.getByText("You are changing this from Proficient to Developing. Give a reason, then save it.")).toBeInTheDocument();
    openWhatIsLeft();
    expect(screen.getByRole("button", { name: /1 changed level needs a reason/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /criteria? left, show what is left/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    expect(await screen.findByText("Give a reason for changing the suggested level.")).toBeInTheDocument();
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
    fireEvent.change(screen.getByLabelText("Reason for the change"), { target: { value: "Cites but does not compare." } });
    fireEvent.click(screen.getByRole("button", { name: "Save change" }));
    expect(await screen.findByText("Confirmed: you changed this from Proficient to Developing.")).toBeInTheDocument();
    expect(requests.find((request) => request.method === "PUT")?.body).toEqual({ level_name: "Developing", override_reason: "Cites but does not compare.", expected_revision: 3 });
  });

  it("shows an unsure suggestion for reference only: not pre-filled, not in accept-all, no reason to differ", async () => {
    const unsure = entry(2, {
      ai_level_name: "Developing", ai_points: 2, ai_confidence: "unsure", level_name: null, points: null,
      ai_snapshot: { reasoning: "Some related work is reviewed.", evidence: [], confidence: "unsure", unsure_reason: "injection_suspected" },
    });
    const used = sheet([entry(1), { ...unsure, level_name: "Developing", points: 2, confirmed: true }, PRESENTATION], { revision: 4 });
    const requests = renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), unsure, PRESENTATION]), "PUT /panel/check-runs/5/sheet/entries/2": used });
    // The surface is one short line, and the disclosure does not say it again.
    expect(await screen.findByText("Not filled in: the manuscript has text aimed at automatic graders, which may have affected this suggestion.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Why this suggestion: Criterion text 2" }));
    expect(screen.getAllByText(/automatic graders|automated grader/)).toHaveLength(1);
    expect(screen.getByText("Suggestion, for reference")).toBeInTheDocument();
    const row = document.getElementById("sheet-row-2")!;
    // The level an unsure suggestion leaned to is named as that on screen, with its unit.
    expect(within(row).getByText("Level it leaned to:")).toBeVisible();
    expect(within(row).getByText("Developing · 2 of 4 points")).toBeInTheDocument();
    expect(within(row).getByText("Not scored: choose a level.")).toBeInTheDocument();
    expect(within(row).queryByRole("radio", { checked: true })).toBeNull();
    // Accept-all covers the decided suggestion only, and says so.
    fireEvent.click(screen.getByRole("button", { name: "Accept 1 remaining suggestion" }));
    const confirm = screen.getByRole("group", { name: "Accept the remaining suggestions" });
    expect(within(confirm).getByText(/The 1 criterion where the system was not sure is not included; choose that level yourself\./)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    // Choosing another level asks for no reason.
    fireEvent.click(within(row).getByRole("radio", { name: /Exemplary/ }));
    expect(within(row).queryByLabelText("Reason for the change")).toBeNull();
    await waitFor(() => expect(requests.find((request) => request.method === "PUT")?.body).toEqual({ level_name: "Exemplary", override_reason: null, expected_revision: 3 }));
  });

  it("chooses the unsure suggestion with one button", async () => {
    const unsure = entry(2, { ai_level_name: "Developing", ai_points: 2, ai_confidence: "unsure", level_name: null, points: null, ai_snapshot: { reasoning: "r", evidence: [], confidence: "unsure" } });
    const used = sheet([{ ...unsure, level_name: "Developing", points: 2, confirmed: true }], { revision: 4 });
    const requests = renderSheet({ "/panel/check-runs/5/sheet": sheet([unsure]), "PUT /panel/check-runs/5/sheet/entries/2": used });
    fireEvent.click(await screen.findByRole("button", { name: "Use this suggestion: Developing, criterion 1" }));
    expect(await screen.findByText("Confirmed: you used the suggestion.")).toBeInTheDocument();
    expect(requests.find((request) => request.method === "PUT")?.body).toEqual({ level_name: "Developing", override_reason: null, expected_revision: 3 });
    expect(screen.queryByRole("button", { name: /Use this suggestion/ })).toBeNull();
  });

  it("keeps Submit closed while a suggestion is unconfirmed, and jumps to the row", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), { ...PRESENTATION, level_name: "Proficient", points: 3, confirmed: true }]) });
    await screen.findAllByText("System sure");
    expect(screen.getByRole("button", { name: "Submit score sheet" })).toBeDisabled();
    openWhatIsLeft();
    fireEvent.click(screen.getByRole("button", { name: "1 suggestion is not confirmed yet." }));
    expect(document.activeElement?.id).toBe("sheet-row-1");
    expect(scrollIntoView).toHaveBeenCalled();
    scrollIntoView.mockRestore();
  });

  it("keeps the submit bar to one line and opens what is missing on demand", async () => {
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), entry(2), PRESENTATION]) });
    await screen.findAllByText("System sure");
    const bar = document.querySelector(".signal-score-sheet__footer") as HTMLElement;
    const toggle = within(bar).getByRole("button", { name: "3 criteria left, show what is left before you can submit" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // The list is in the bar's markup but closed, so it takes no room there.
    expect(within(bar).queryByRole("list", { name: "Before you can submit" })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = within(bar).getByRole("list", { name: "Before you can submit" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    // Escape closes it and puts focus back on the button that opened it.
    fireEvent.keyDown(within(list).getAllByRole("button")[0], { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    // Choosing a reason closes the list and moves to that row.
    fireEvent.click(toggle);
    fireEvent.click(within(bar).getByRole("button", { name: "1 presentation criterion still needs a score." }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement?.id).toBe("sheet-row-3");
  });

  it("closes the open list when focus leaves the bar or a click lands outside it", async () => {
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1), entry(2), PRESENTATION]) });
    await screen.findAllByText("System sure");
    const bar = document.querySelector(".signal-score-sheet__footer") as HTMLElement;
    const toggle = within(bar).getByRole("button", { name: /show what is left/ });
    // Moving inside the bar keeps it open.
    fireEvent.click(toggle);
    const item = within(bar).getAllByRole("button", { name: /not confirmed yet|still needs/ })[0];
    fireEvent.blur(toggle, { relatedTarget: item });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // Shift+Tab back up the sheet: focus leaves the bar, so the list closes.
    const report = screen.getByRole("button", { name: "The instructor's report for this manuscript (read only)" });
    fireEvent.blur(toggle, { relatedTarget: report });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // A click anywhere outside the bar closes it too.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(document.getElementById("sheet-row-1")!);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // A click inside the bar does not.
    fireEvent.click(toggle);
    fireEvent.pointerDown(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  // Every PUT is held open until the test answers it, so choices can be made
  // while a save is still running.
  async function renderHeldSaves() {
    const puts: { body: { level_name: string | null; expected_revision: number }; answer: (response: Response) => void }[] = [];
    const stubbed = routeFetch({
      "/panel/check-runs/5/sheet": sheet([PRESENTATION]),
      "/panel/check-runs/5/report": REPORT, "/panel/check-runs/5/document": VIEWER,
      "/panel/check-runs/5/comments": { items: [], total: 0, page: 1, page_size: 200 },
    });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => (init?.method ?? "GET").toUpperCase() === "PUT"
      ? new Promise<Response>((resolve) => { puts.push({ body: JSON.parse(String(init?.body)), answer: resolve }); })
      : stubbed.fetcher(input, init)));
    renderWithProviders(<ScoreSheetPage />, { route: "/my-sheets/5", path: "/my-sheets/:checkRunId", authInstructorId: 9 });
    const row = await waitFor(() => {
      const found = document.getElementById("sheet-row-3");
      if (!found) throw new Error("sheet not loaded yet");
      return found;
    });
    const radio = (name: string) => within(row).getByRole("radio", { name: new RegExp(name) });
    const pick = (name: string) => { radio(name).focus(); fireEvent.click(radio(name)); };
    const savedAs = (level: string, revision: number) => new Response(JSON.stringify(
      sheet([{ ...PRESENTATION, level_name: level, points: LEVELS.find((item) => item.name === level)!.points, confirmed: true }], { revision })), { status: 200 });
    return { row, puts, radio, pick, savedAs };
  }

  it("saves the last level chosen while an earlier save was running, and keeps focus on it", async () => {
    const { row, puts, radio, pick, savedAs } = await renderHeldSaves();
    pick("Exemplary");
    await waitFor(() => expect(puts).toHaveLength(1));
    // Two quick changes while the first save runs: the radios stay focusable,
    // and the one the panelist ends on is checked and focused.
    for (const item of within(row).getAllByRole("radio")) expect(item).not.toBeDisabled();
    pick("Proficient");
    pick("Developing");
    expect(radio("Developing")).toHaveFocus();
    expect(radio("Developing")).toBeChecked();
    expect(puts).toHaveLength(1);
    // The first save ends: only the last choice is sent, on the new revision.
    puts[0].answer(savedAs("Exemplary", 4));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].body).toMatchObject({ level_name: "Developing", expected_revision: 4 });
    expect(radio("Developing")).toBeChecked();
    puts[1].answer(savedAs("Developing", 5));
    await waitFor(() => expect(screen.getByText(/^Saved/)).toBeInTheDocument());
    // At rest the checked radio, the focused one and the saved level agree.
    expect(radio("Developing")).toBeChecked();
    expect(radio("Developing")).toHaveFocus();
    expect(puts).toHaveLength(2);
  });

  it("names a choice that was dropped because the save before it failed", async () => {
    const { puts, radio, pick } = await renderHeldSaves();
    pick("Exemplary");
    await waitFor(() => expect(puts).toHaveLength(1));
    pick("Proficient");
    puts[0].answer(new Response(JSON.stringify({ detail: { code: "server_error", message: "Boom" } }), { status: 500 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Proficient was not saved because the save before it did not go through. Choose it again.");
    // Nothing was sent for the dropped choice, and the radio no longer claims it.
    expect(puts).toHaveLength(1);
    expect(radio("Proficient")).not.toBeChecked();
    // Choosing again clears the note and saves.
    pick("Proficient");
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(screen.queryByText(/was not saved because the save before it/)).not.toBeInTheDocument();
  });

  it("says in the bar when every row is confirmed", async () => {
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1, { confirmed: true })]) });
    const bar = (await screen.findByText("Every row is confirmed")).closest(".signal-score-sheet__footer") as HTMLElement;
    expect(within(bar).getByRole("button", { name: "Submit score sheet" })).toBeEnabled();
    expect(within(bar).queryByRole("button", { name: /show what is left/ })).toBeNull();
  });

  it("keeps the Presentation marker on a presentation row in the submit dialog", async () => {
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1, { confirmed: true }), { ...PRESENTATION, level_name: "Proficient", points: 3, confirmed: true }]) });
    fireEvent.click(await screen.findByRole("button", { name: "Submit score sheet" }));
    const levels = within(await screen.findByRole("dialog", { name: "Submit your score sheet?" })).getByRole("table", { name: "The level you are submitting for each criterion" });
    const presentationRow = within(levels).getByRole("row", { name: /2\. Criterion text 3/ });
    expect(within(presentationRow).getByText("Presentation")).toBeInTheDocument();
    expect(within(within(levels).getByRole("row", { name: /1\. Criterion text 1/ })).queryByText("Presentation")).toBeNull();
  });

  it("on a 422 from submit says what is missing and moves to the first row the server named", async () => {
    const ready = sheet([entry(1, { confirmed: true }), entry(2, { confirmed: true })]);
    renderSheet({
      "/panel/check-runs/5/sheet": ready,
      "POST /panel/check-runs/5/sheet/submit": apiError(422, "panel_sheet_incomplete", "Confirm a level for every criterion before submitting. 1 not confirmed yet.",
        { criterion_ids: [2], empty_criterion_ids: [], unconfirmed_criterion_ids: [2] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Submit score sheet" }));
    const dialog = await screen.findByRole("dialog", { name: "Submit your score sheet?" });
    expect(within(dialog).getByText("2 suggestions accepted")).toBeInTheDocument();
    expect(within(dialog).getByText("0 levels you chose instead of the suggestion")).toBeInTheDocument();
    // Each criterion's level as it will be submitted.
    const levels = within(dialog).getByRole("table", { name: "The level you are submitting for each criterion" });
    expect(within(levels).getByRole("row", { name: /1\. Criterion text 1\s*Proficient\s*3 of 4/ })).toBeInTheDocument();
    expect(within(levels).getByRole("row", { name: /Capstone Manuscript Format\s*6 of 8/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Submit score sheet" }));
    expect(await screen.findByText("Confirm a level for every criterion before submitting. 1 not confirmed yet.")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement?.id).toBe("sheet-row-2"));
  });

  it("on a 409 offers to reload the sheet instead of overwriting", async () => {
    const requests = renderSheet({
      "/panel/check-runs/5/sheet": sheet([entry(1), PRESENTATION]),
      "PUT /panel/check-runs/5/sheet/entries/1": apiError(409, "panel_sheet_changed", "This score sheet changed since you opened it. Reload it and check your entries before saving again.", { revision: 6 }),
    });
    await screen.findAllByText("System sure");
    fireEvent.click(screen.getByRole("button", { name: "Keep suggestion" }));
    expect(await screen.findByText("This score sheet changed")).toBeInTheDocument();
    const before = requests.filter((request) => request.path === "/panel/check-runs/5/sheet").length;
    fireEvent.click(screen.getByRole("button", { name: "Reload the sheet" }));
    await waitFor(() => expect(requests.filter((request) => request.path === "/panel/check-runs/5/sheet").length).toBe(before + 1));
  });

  it("shows a submitted sheet as read-only text, and the withheld report state plainly", async () => {
    renderSheet({
      "/panel/check-runs/5/sheet": sheet([entry(1, { confirmed: true })], { status: "submitted", editable: false, submitted_at: "2026-11-28T08:00:00Z" }),
    });
    expect(await screen.findByText(/^Submitted /)).toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(document.querySelector(".signal-sheet-row__readonly")).toHaveTextContent("Your level: Proficient, 3 of 4 points");
    expect(screen.getByRole("link", { name: "Back to my score sheets" })).toHaveAttribute("href", "/my-sheets");
    fireEvent.click(screen.getByRole("button", { name: "The instructor's report for this manuscript (read only)" }));
    expect(await screen.findByText("Recorded grades are hidden until you submit your sheet")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("counts one comment as one comment on its tab", async () => {
    renderSheet({
      "/panel/check-runs/5/sheet": sheet([entry(1)]),
      "/panel/check-runs/5/comments": { items: [{ id: 1, check_run_id: 5, author: { id: 9, display_name: "P", role: "panelist" }, is_mine: true, page: 1,
        anchor: { kind: "pdf_region", page: 1, rects: [{ x: 0, y: 0, w: 1, h: 1 }] }, quote_verified: false, body: "x", created_at: "2026-11-28T00:00:00Z", edited_at: null, edited: false }],
        total: 1, page: 1, page_size: 200 },
    });
    expect(await screen.findByRole("tab", { name: "Comments, 1 comment" })).toBeInTheDocument();
  });

  it("draws the sheet's progress, each row's state and the pass mark, with the same facts in words", async () => {
    const unsure = entry(2, { ai_level_name: "Developing", ai_points: 2, ai_confidence: "unsure", level_name: null, points: null, ai_snapshot: { reasoning: "r", evidence: [], confidence: "unsure" } });
    renderSheet({ "/panel/check-runs/5/sheet": sheet([entry(1, { confirmed: true }), unsure, entry(4), PRESENTATION]) });
    // Progress: one confirmed, one suggestion waiting, two empty rows.
    const progress = await screen.findByRole("group", { name: "1 of 4 criteria confirmed" });
    expect(progress).toHaveTextContent(/1 confirmed.*1 to confirm.*2 empty/);
    // A row is marked confirmed only where the panelist confirmed it.
    const chipOf = (id: number) => (document.getElementById(`sheet-row-${id}`) as HTMLElement).querySelector(".signal-sheet-row__head")!.textContent;
    expect(chipOf(1)).toContain("Confirmed");
    expect(chipOf(4)).toContain("To confirm");
    expect(chipOf(4)).not.toContain("Confirmed");
    expect(chipOf(2)).toContain("Not scored");
    expect(chipOf(3)).toContain("Not scored");
    // The suggested level is marked on its option; an unsure one says so.
    const sure = document.getElementById("sheet-row-4") as HTMLElement;
    expect(within(within(sure).getByRole("radio", { name: /Proficient/ }).closest("label") as HTMLElement).getByText("Suggested")).toBeInTheDocument();
    const notSure = document.getElementById("sheet-row-2") as HTMLElement;
    expect(within(within(notSure).getByRole("radio", { name: /Developing/ }).closest("label") as HTMLElement).getByText("Not sure")).toBeInTheDocument();
    for (const radio of within(notSure).getAllByRole("radio")) expect(radio).not.toBeChecked();
    // The section's own confirmed points are filled against the pass mark tick: 3 of 16.
    const points = document.querySelector(".signal-score-sheet__points") as HTMLElement;
    expect(points.querySelector(".signal-vis-track__tick")).toHaveAttribute("x1", "75%");
    expect(points.querySelector(".signal-vis-track__fill")).toHaveAttribute("width", "18.75%");
    expect(within(points).getByText("Pass mark: 75 out of 100 (12 of 16 points)")).toBeInTheDocument();
    expect(within(points).getByText("So far: 3 of 16 points, below the pass mark")).toBeInTheDocument();
    expect(points.textContent).not.toContain("%");
  });

  it("says when the sheet is not the panelist's to open", async () => {
    renderSheet({ "/panel/check-runs/5/sheet": apiError(404, "not_found", "This check could not be found, or it is not assigned to your panel.") });
    expect(await screen.findByText(/This score sheet is not part of your access/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to my score sheets" })).toHaveAttribute("href", "/my-sheets");
  });
});
