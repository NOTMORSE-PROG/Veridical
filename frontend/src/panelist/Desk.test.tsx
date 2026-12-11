// The panelist desk: tabs by role, shared findings through the panelist's own
// routes, the chair's result, and the frozen state once a result is recorded.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelSheetOut } from "../api/types";
import { ScoreSheetPage } from "../panel/ScoreSheetPage";
import { renderWithProviders } from "../test/renderWithProviders";
import { apiError, routeFetch } from "../test/routeFetch";

vi.mock("../document/PdfPane", () => ({ PdfPane: () => <div>PDF source</div> }));

const LEVELS = [
  { level: 4, name: "Exemplary", descriptor: "Complete.", points: 4 },
  { level: 3, name: "Proficient", descriptor: "Minor gaps.", points: 3 },
];
const ROW = {
  criterion_id: 1, text: "Criterion text 1", scope: "paper", levels: LEVELS, max_points: 4,
  ai_level_name: "Proficient", ai_points: 3, ai_snapshot: null, level_name: "Proficient", points: 3,
  override_reason: null, confirmed: true, confirmed_at: "2026-11-28T07:00:00Z", overrides_suggestion: false, updated_at: "2026-11-28T07:00:00Z",
};

function sheet(over: Record<string, unknown> = {}): PanelSheetOut {
  return {
    sheet_id: 7, check_run_id: 5, status: "draft", revision: 3, submitted_at: null, reopened_at: null, editable: true,
    is_chair: false, result_recorded: false, chair: null, n_entries: 1, n_empty: 0, n_unconfirmed: 0,
    sections: [{ rubric_id: 1, title: "Capstone Manuscript Format", position: 0, pass_mark: 75, max_points: 4, total_points: 3, n_empty: 0, n_unconfirmed: 0, entries: [ROW] }],
    ...over,
  } as unknown as PanelSheetOut;
}
const SUBMITTED = { status: "submitted", editable: false, submitted_at: "2026-11-28T08:00:00Z" };

const FLAG_OPEN = {
  id: 9, check_kind: "statistical_forensics", severity: "high", criterion_text: null, evidence_excerpt: "t(28) = 2.1, p = .001",
  page_anchor: "page 4", is_passage_level: false, problem_kind: null, cited_text: null, matched_ref: null,
  overridden: false, finding_confirmed: false, last_action: null,
};
const FLAG_DISMISSED = {
  ...FLAG_OPEN, id: 10, severity: "low", evidence_excerpt: "Reyes (2019) is not in the list", overridden: true, last_action: "dismissed",
  last_actor_name: "Prof. Reyes", last_actor_role: "panelist", last_action_at: "2026-11-28T09:00:00Z", state_note: "It is in the appendix list.",
};

function report(over: Record<string, unknown> = {}, view: Record<string, unknown> = {}) {
  return {
    withheld_until_submitted: false,
    report: {
      check_run_id: 5, manuscript_group_label: "Group Alpha", manuscript_original_filename: "alpha.pdf", rubric_title: "R", llm_mode: "fake",
      assessment_revision: 7, status: "conditionally_ready", reason: "Two criteria need a closer look.", result: null, panel_assigned: 3, panel_submitted: 2,
      system_reading_note: "This is the system's suggestion only.", results: [],
      rubric_sections: [{
        title: "Capstone Manuscript Format", kind: "general", position: 0, counts_toward_readiness: true, max_points: 4, pass_mark: 75,
        n_levelled: 1, pending_presentation_points: 0, n_presentation_criteria: 0, is_current: true, needs_review: false, achieved_points: 3,
        rating_basis: "panel", rating_basis_label: "From 2 of 3 sheets", panel_points: 3.5, panel_max_points: 4, panel_sheets: 2, panel_assigned: 3, panel_state: "met",
        criteria: [{ criterion_id: 1, text: "Criterion text 1", type: "semantic", weight_importance: "high", kind: "semantic", basis: null, anchor: null, reasoning: null, reason: null, evidence: [], level: null }],
      }],
      ...view,
    },
    flags: [FLAG_OPEN, FLAG_DISMISSED] as Record<string, unknown>[], finding_details: [], chair: null, is_chair: false, result_recorded: false,
    ...over,
  };
}

const COMPARISON = {
  check_run_id: 5, group_id: 1, group_name: "Group Alpha", disagreement_spread_fraction: 0.25,
  panelists: [
    { panelist_id: 9, display_name: "Prof. Ana Cruz", on_panel: true, sheet_id: 7, state: "submitted", revision: 3, submitted_at: "2026-11-28T08:00:00Z", is_chair: true },
    { panelist_id: 4, display_name: "Prof. Reyes", on_panel: true, sheet_id: 8, state: "submitted", revision: 2, submitted_at: "2026-11-28T08:30:00Z", is_chair: false },
    { panelist_id: 5, display_name: "Prof. Lim", on_panel: true, sheet_id: null, state: "not_started", revision: null, submitted_at: null, is_chair: false },
  ],
  sections: [{
    rubric_id: 1, title: "Capstone Manuscript Format", position: 0, pass_mark: 75, max_points: 4,
    criteria: [{
      criterion_id: 1, text: "Criterion text 1", scope: "paper", max_points: 4, ai_proposal: null, instructor_level: null, n_submitted: 2, mean_points: 3.5, spread: 1, disagreement: false,
      entries: [
        { panelist_id: 9, sheet_id: 7, state: "submitted", level_name: "Proficient", points: 3, override_reason: null, confirmed: true },
        { panelist_id: 4, sheet_id: 8, state: "submitted", level_name: "Exemplary", points: 4, override_reason: null, confirmed: true },
      ],
    }],
    totals: [
      { panelist_id: 9, sheet_id: 7, state: "submitted", total_points: 3, max_points: 4, complete: true, meets_pass_mark: true },
      { panelist_id: 4, sheet_id: 8, state: "submitted", total_points: 4, max_points: 4, complete: true, meets_pass_mark: true },
    ],
    panel_mean_total: 3.5, meets_pass_mark_by_panel_mean: null,
  }],
  chair: { panelist_id: 9, display_name: "Prof. Ana Cruz", is_you: true, deactivated: false }, result: null,
};
const RECORD = { decision: "approved", note: "The panel agreed.", recorded_by_name: "Prof. Ana Cruz", recorded_by_role: "panel_chair", recorded_at: "2026-11-29T01:00:00Z", missing_sheets: ["Prof. Lim"] };
const VIEWER = { manuscript_id: 1, original_filename: "alpha.pdf", source_format: "pdf", available: false, unavailable_reason: "Not stored in this test.", purged_at: null, page_count: null, regions: [] };

function renderDesk(routes: Record<string, unknown>, route = "/my-sheets/5") {
  const stubbed = routeFetch({
    "/panel/check-runs/5/document": VIEWER,
    "/panel/check-runs/5/comments": { items: [], total: 0, page: 1, page_size: 200 },
    ...routes,
  });
  vi.stubGlobal("fetch", stubbed.fetcher);
  renderWithProviders(<ScoreSheetPage />, { route, path: "/my-sheets/:checkRunId", authInstructorId: 9 });
  return stubbed.requests;
}

async function openTab(name: string | RegExp) {
  fireEvent.click(await screen.findByRole("tab", { name }));
}

describe("panelist desk tabs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives a panelist who is not the chair a score sheet, findings and comments, and no Result tab", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report() });
    await screen.findByRole("tab", { name: /Score sheet/ });
    expect(screen.getByRole("tab", { name: "Findings, 2 findings" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Comments/ })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Result" })).not.toBeInTheDocument();
    expect(screen.queryByText("You are the chair")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My manuscripts" })).toHaveAttribute("href", "/my-sheets");
  });

  it("adds the Result tab and a chair chip for the chair", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet({ is_chair: true }), "/panel/check-runs/5/report": report({ is_chair: true }) });
    expect(await screen.findByRole("tab", { name: "Result" })).toBeInTheDocument();
    expect(screen.getByText("You are the chair")).toBeInTheDocument();
  });

  it("opens on the tab a link asks for", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet({ is_chair: true }), "/panel/check-runs/5/report": report({ is_chair: true }), "/panel/check-runs/5/panel": COMPARISON }, "/my-sheets/5?tab=result");
    expect(await screen.findByRole("tab", { name: "Result", selected: true })).toBeInTheDocument();
  });

  it("shows the sheet when a panelist who is not the chair follows a link to the result", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report() }, "/my-sheets/5?tab=result");
    expect(await screen.findByRole("tab", { name: /Score sheet/, selected: true })).toBeInTheDocument();
  });
});

describe("findings tab", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists each finding with its shared state and who acted", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report() });
    await openTab(/Findings/);
    const cards = await screen.findAllByRole("article");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText("Open")).toBeInTheDocument();
    expect(within(cards[1]).getByText("Dismissed")).toBeInTheDocument();
    expect(within(cards[1]).getByText(/Prof\. Reyes/)).toBeInTheDocument();
    expect(within(cards[1]).getByText(/It is in the appendix list/)).toBeInTheDocument();
    expect(within(cards[1]).queryByRole("button", { name: /^Dismiss/ })).not.toBeInTheDocument();
    expect(within(cards[1]).queryByRole("button", { name: /^Confirm/ })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/fabricat|plagiar/i);
  });

  it("shows every panelist's note on a finding, labelled as a note to the panel", async () => {
    const flag = { ...FLAG_OPEN, notes: [
      { author_name: "Ana", is_you: false, at: "2026-11-28T09:00:00Z", text: "Check the table." },
      { author_name: "Cora", is_you: true, at: "2026-11-28T10:00:00Z", text: "Agree, see page 3." },
    ] };
    renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report({ flags: [flag] }) });
    await openTab(/Findings/);
    const notes = await screen.findByRole("region", { name: "Note to the panel" });
    expect(within(notes).getAllByRole("listitem")).toHaveLength(2);
    expect(within(notes).getByText("Ana:")).toBeInTheDocument();
    expect(within(notes).getByText(/Agree, see page 3/)).toBeInTheDocument();
  });

  it("marks the finding's evidence quote in the Word pane when it is shown in the manuscript", async () => {
    const flag = { ...FLAG_OPEN, evidence_excerpt: "was tested twice", page_anchor: "\u00b61" };
    renderDesk({
      "/panel/check-runs/5/document": {
        ...VIEWER, source_format: "docx", available: true, unavailable_reason: null,
        regions: [{ flag_id: 9, kind: "paragraph_only", page: null, end_page: null, bbox: null, all_bboxes: [], paragraph: 1, index: null }],
      },
      "/panel/check-runs/5/document/paragraphs": { paragraphs: [{ paragraph: 1, text: "The system was tested twice today.", heading_level: null }], tables: [], images: [], omitted_image_occurrences: 0, native_math: null },
      "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report({ flags: [flag] }),
    });
    await openTab(/Findings/);
    fireEvent.click(await screen.findByRole("button", { name: /Show in manuscript/ }));
    await waitFor(() => expect(document.querySelector("mark.signal-docx-quote--finding")?.textContent).toBe("was tested twice"));
    // Clicking the marked paragraph on the paper opens the finding's card.
    fireEvent.click(await screen.findByRole("button", { name: /Paragraph location/ }));
    await waitFor(() => expect(document.querySelector("li.signal-panelist-finding[data-selected]")).toHaveFocus());
  });

  it("lists the words given with an action in the notes, with who and what they did", async () => {
    const flag = { ...FLAG_OPEN, notes: [
      { author_name: "Ana", action: "annotated", at: "2026-11-28T09:00:00Z", text: "Check the table." },
      { author_name: "Cora", action: "restored", at: "2026-11-28T10:00:00Z", text: "Second look: a one-tailed test." },
    ], page_anchor: "\u00b620", ordinal: 16, id: 400 };
    renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report({ flags: [flag] }) });
    await openTab(/Findings/);
    const notes = await screen.findByRole("region", { name: "Note to the panel" });
    expect(within(notes).getByText("Cora, kept it open:")).toBeInTheDocument();
    expect(within(notes).getByText("Ana:")).toBeInTheDocument();
    // One number for the paragraph and the finding: no raw anchor, no internal id.
    expect(document.body).not.toHaveTextContent(/\u00b620|finding 400/);
    expect(screen.getByRole("button", { name: /Extracted paragraph 21\), finding 16/ })).toBeInTheDocument();
  });

  it("confirms a finding through the panelist route with the current assessment revision", async () => {
    const after = report();
    const confirmed = { ...FLAG_OPEN, finding_confirmed: true, last_action: "confirmed", last_actor_name: "Prof. Ana Cruz", last_actor_role: "panelist", last_action_at: "2026-11-28T10:00:00Z" };
    after.flags[0] = confirmed;
    const requests = renderDesk({
      "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report(),
      "POST /panel/check-runs/5/findings/9/confirm-finding": { flags: [confirmed], unchanged_ids: [], batch_id: null, report: after },
    });
    await openTab(/Findings/);
    fireEvent.click(await screen.findByRole("button", { name: /^Confirm/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Checked against the tables.  " } });
    fireEvent.click(screen.getAllByRole("button", { name: /Confirm/ }).at(-1)!);
    await waitFor(() => expect(requests.find((request) => request.method === "POST")).toBeTruthy());
    const call = requests.find((request) => request.method === "POST");
    expect(call?.path).toBe("/panel/check-runs/5/findings/9/confirm-finding");
    expect(call?.body).toEqual({ note: "Checked against the tables.", expected_revision: 7 });
  });

  it("requires a reason to dismiss and sends it to the panelist override route", async () => {
    const after = report();
    const dismissed = { ...FLAG_OPEN, overridden: true, last_action: "dismissed", last_actor_name: "Prof. Ana Cruz", last_actor_role: "panelist", last_action_at: "2026-11-28T10:00:00Z" };
    after.flags[0] = dismissed;
    const requests = renderDesk({
      "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report(),
      "POST /panel/check-runs/5/findings/9/override": { flags: [dismissed], unchanged_ids: [], batch_id: null, report: after },
    });
    await openTab(/Findings/);
    fireEvent.click(await screen.findByRole("button", { name: /^Dismiss/ }));
    fireEvent.click(screen.getAllByRole("button", { name: /Dismiss/ }).at(-1)!);
    expect(requests.some((request) => request.method === "POST")).toBe(false);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "The p value is typed correctly." } });
    fireEvent.click(screen.getAllByRole("button", { name: /Dismiss/ }).at(-1)!);
    await waitFor(() => expect(requests.find((request) => request.method === "POST")?.body).toEqual({ reason: "The p value is typed correctly.", expected_revision: 7 }));
    expect(requests.find((request) => request.method === "POST")?.path).toBe("/panel/check-runs/5/findings/9/override");
  });

  it("only talks to the panelist routes", async () => {
    const requests = renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report() });
    await openTab(/Findings/);
    await screen.findAllByRole("article");
    expect(requests.every((request) => request.path.startsWith("/panel/") || request.path.startsWith("/auth/") || request.path === "/health")).toBe(true);
  });

  it("shows the plain recorded-result message when a write is refused with 409", async () => {
    renderDesk({
      "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report(),
      "POST /panel/check-runs/5/findings/9/override": apiError(409, "panel_result_recorded", "The chair has recorded this group's result for this check. Nothing can change until the chair reopens it."),
    });
    await openTab(/Findings/);
    fireEvent.click(await screen.findByRole("button", { name: /^Dismiss/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Typed correctly." } });
    fireEvent.click(screen.getAllByRole("button", { name: /Dismiss/ }).at(-1)!);
    expect(await screen.findByText(/The chair has recorded this group's result for this check/)).toBeInTheDocument();
  });
});

describe("findings evidence and shared state", () => {
  afterEach(() => vi.unstubAllGlobals());

  const evidence = {
    ordinal: 3, title: "P value does not match its statistic", check_family: "Statistical forensics", location: "page 4",
    what_to_check: "Recompute the p value from the reported statistic and compare.",
    arithmetic: { reported: "p = .001", recalculated: "p = .045", values: [{ label: "t", value: 2.1 }, { label: "df", value: 28 }] },
  };

  function withEvidence() {
    const base = report();
    base.flags[0] = { ...FLAG_OPEN, ...evidence } as Record<string, unknown>;
    return { ...base, finding_details: [{ id: 9, ai_verdict_summary: "p_value_mismatch", ai_reasoning: "The statistic gives a larger p value." }] };
  }

  it("shows the instructor's title, number, check, arithmetic, location and what to check", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": withEvidence() });
    await openTab(/Findings/);
    expect(await screen.findByText("Finding 3 of 2 · Statistical forensics")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "P value does not match its statistic" })).toBeInTheDocument();
    expect(screen.getByText("The statistic gives a larger p value.")).toBeInTheDocument();
    expect(screen.getByText("Reported in manuscript")).toBeInTheDocument();
    expect(screen.getByText("p = .045")).toBeInTheDocument();
    expect(screen.getByText("df")).toBeInTheDocument();
    expect(screen.getByText("Recompute the p value from the reported statistic and compare.")).toBeInTheDocument();
  });

  it("restores a dismissed finding with a reason and names who dismissed it", async () => {
    const after = report();
    const requests = renderDesk({
      "/panel/check-runs/5/sheet": sheet(), "/panel/check-runs/5/report": report(),
      "POST /panel/check-runs/5/findings/10/restore": { flags: [{ ...FLAG_DISMISSED, overridden: false, last_action: "reopened" }], unchanged_ids: [], batch_id: null, report: after },
    });
    await openTab(/Findings/);
    fireEvent.click(await screen.findByRole("button", { name: /^Restore/ }));
    expect(screen.getByText("Someone on the panel has already acted on this")).toBeInTheDocument();
    expect(screen.getByText(/Prof\. Reyes dismissed this finding/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "The appendix list is not part of the references." } });
    fireEvent.click(screen.getAllByRole("button", { name: /Restore/ }).at(-1)!);
    await waitFor(() => expect(requests.find((request) => request.method === "POST")?.body).toEqual({
      reason: "The appendix list is not part of the references.", expected_revision: 7,
    }));
  });

  it("summarises the findings by check for the chair before recording", async () => {
    renderDesk({
      "/panel/check-runs/5/sheet": sheet({ ...SUBMITTED, is_chair: true }), "/panel/check-runs/5/report": report({ is_chair: true }),
      "/panel/check-runs/5/panel": COMPARISON,
    });
    await openTab("Result");
    const block = (await screen.findByRole("heading", { name: "Findings" })).closest("section") as HTMLElement;
    expect(within(block).getByText("0 confirmed")).toBeInTheDocument();
    expect(within(block).getByText("1 dismissed")).toBeInTheDocument();
    expect(within(block).getByText("1 open")).toBeInTheDocument();
  });
});

describe("the desk once the result is recorded", () => {
  afterEach(() => vi.unstubAllGlobals());

  const frozenSheet = () => sheet({ ...SUBMITTED, result_recorded: true });
  const frozenReport = () => report({ result_recorded: true }, { result: RECORD });

  it("freezes the score sheet and says who recorded the result", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": frozenSheet(), "/panel/check-runs/5/report": frozenReport() });
    expect(await screen.findByText("The result has been recorded")).toBeInTheDocument();
    expect(screen.getByText(/Prof\. Ana Cruz/)).toBeInTheDocument();
    expect(screen.getByText(/cannot change until the chair reopens it/)).toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  it("freezes the findings: no action buttons, one notice", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": frozenSheet(), "/panel/check-runs/5/report": frozenReport() });
    await openTab(/Findings/);
    await screen.findAllByRole("article");
    expect(screen.getAllByText("The result has been recorded")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^(Confirm|Dismiss|Add note)/ })).not.toBeInTheDocument();
  });

  it("turns a refused sheet save into the recorded-result message", async () => {
    renderDesk({
      "/panel/check-runs/5/sheet": sheet({ sections: [{ rubric_id: 1, title: "Capstone Manuscript Format", position: 0, pass_mark: 75, max_points: 4, total_points: 3, n_empty: 0, n_unconfirmed: 1, entries: [{ ...ROW, confirmed: false, confirmed_at: null }] }] }),
      "/panel/check-runs/5/report": report({ withheld_until_submitted: true }, { result: null }),
      "PUT /panel/check-runs/5/sheet/entries/1": apiError(409, "panel_result_recorded", "The chair has recorded this group's result for this check. Nothing can change until the chair reopens it."),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Keep suggestion" }));
    expect(await screen.findByText("The result has been recorded")).toBeInTheDocument();
    expect(screen.getByText(/Nothing can change until the chair reopens it/)).toBeInTheDocument();
  });
});

describe("a panelist who never submitted, after the result", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sees the closed sheet without scoring prompts or a submit bar", async () => {
    renderDesk({
      "/panel/check-runs/5/sheet": sheet({ result_recorded: true, editable: false, n_empty: 1, sections: [{ rubric_id: 1, title: "Capstone Manuscript Format", position: 0, pass_mark: 75, max_points: 4, total_points: 0, n_empty: 1, n_unconfirmed: 0, entries: [{ ...ROW, level_name: null, points: null, confirmed: false, confirmed_at: null, ai_level_name: null, ai_points: null }] }] }),
      "/panel/check-runs/5/report": report({ result_recorded: true, withheld_until_submitted: true }, { result: null }),
    });
    expect(await screen.findByText("The result has been recorded")).toBeInTheDocument();
    expect(screen.getByText(/No score sheet was submitted from you before the result was recorded/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Submit score sheet/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/criteri(on|a) left/)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/needs? your score|Choose the level/);
    expect(screen.getByText("Not submitted")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/below the pass mark/);
  });
});

describe("the chair's Result tab", () => {
  afterEach(() => vi.unstubAllGlobals());

  const chairRoutes = (over: Record<string, unknown> = {}) => ({
    "/panel/check-runs/5/sheet": sheet({ ...SUBMITTED, is_chair: true }),
    "/panel/check-runs/5/report": report({ is_chair: true }),
    "/panel/check-runs/5/panel": COMPARISON,
    ...over,
  });

  it("stays closed until the chair's own sheet is submitted, and says why", async () => {
    const requests = renderDesk({
      "/panel/check-runs/5/sheet": sheet({ is_chair: true }), "/panel/check-runs/5/report": report({ is_chair: true, withheld_until_submitted: true }, { result: null }),
    });
    await openTab("Result");
    expect(await screen.findAllByText(/Submit your own score sheet first/)).toHaveLength(1);
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
    expect(requests.some((request) => request.path === "/panel/check-runs/5/panel")).toBe(false);
  });

  it("shows the sheets side by side as one block per criterion, and the system's reading as a suggestion", async () => {
    renderDesk(chairRoutes());
    await openTab("Result");
    const list = await screen.findByRole("list", { name: /sheets side by side/ });
    expect(within(list).getByText("Criterion text 1")).toBeInTheDocument();
    expect(within(list).getByText("Proficient, 3 of 4")).toBeInTheDocument();
    expect(within(list).getByText("Exemplary, 4 of 4")).toBeInTheDocument();
    expect(within(list).getAllByText(/Prof\. Ana Cruz/).length).toBeGreaterThan(0);
    expect(within(list).getAllByText("Not started").length).toBeGreaterThan(0);
    expect(screen.getByText(/This is the system's suggestion only/)).toBeInTheDocument();
    expect(screen.getByText(/Pass mark: 3 of 4 points/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("%");
    expect(document.body).not.toHaveTextContent("out of 100");
  });

  it("warns that a sheet is missing before the chair records the result", async () => {
    renderDesk(chairRoutes());
    await openTab("Result");
    expect(await screen.findAllByText(/Prof\. Lim/)).not.toHaveLength(0);
    expect(screen.getByText("1 sheet is not submitted")).toBeInTheDocument();
  });

  it("records the result after a confirmation, asking for a note only where the result differs from the system's reading", async () => {
    const after = report({ is_chair: true, result_recorded: true }, { result: RECORD });
    const requests = renderDesk(chairRoutes({ "POST /panel/check-runs/5/decision": after }));
    await openTab("Result");
    // The system reads Conditionally Ready: returning for revision agrees with it.
    fireEvent.click(await screen.findByRole("radio", { name: /Returned for revision/ }));
    expect(screen.getByLabelText("Note (optional for this result)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record result" }));
    const dialog = await screen.findByRole("dialog");
    expect(requests.some((request) => request.path.endsWith("/decision"))).toBe(false);
    fireEvent.click(within(dialog).getAllByRole("button").find((button) => /^Record/.test(button.textContent ?? ""))!);
    await waitFor(() => expect(requests.find((request) => request.path.endsWith("/decision"))?.body).toMatchObject({ decision: "returned", expected_revision: 7 }));
    expect(await screen.findByRole("heading", { name: "Recorded result" })).toBeInTheDocument();
  });

  it("makes the note required when the result differs from the system's reading, and says so before the confirmation", async () => {
    const requests = renderDesk(chairRoutes());
    await openTab("Result");
    expect(await screen.findByText(/A note is required when the result differs/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("radio", { name: /Approved for defense/ }));
    expect(screen.getByLabelText("Note (required, at least 10 characters)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record result" }));
    expect(await screen.findByText("Write at least 10 characters before recording.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(requests.some((request) => request.path.endsWith("/decision"))).toBe(false);
  });

  it("makes the note required when the result disagrees with the panel's pass-mark standing", async () => {
    const base = report({ is_chair: true });
    // The system reads Ready, so approving agrees with it; the panel is below the pass mark.
    base.report.status = "ready";
    base.report.rubric_sections[0].panel_state = "below";
    renderDesk(chairRoutes({ "/panel/check-runs/5/report": base }));
    await openTab("Result");
    fireEvent.click(await screen.findByRole("radio", { name: /Approved for defense/ }));
    expect(screen.getByLabelText("Note (required, at least 10 characters)")).toBeInTheDocument();
    expect(screen.getByText(/the panel's points are below the pass mark/)).toBeInTheDocument();
  });

  it("reads the note rule and its minimum length from the server before a result is chosen", async () => {
    const base = report({ is_chair: true, decision_note_rules: {
      min_length: 12, panel_state: "below", panel_reading: "Below the pass mark",
      by_decision: {
        approved: { note_required: true, because: ["panel_pass_mark"], reason: "The panel's points are below the pass mark." },
        returned: { note_required: false, because: [], reason: null },
        rejected: { note_required: false, because: [], reason: null },
      },
    } });
    renderDesk(chairRoutes({ "/panel/check-runs/5/report": base }));
    await openTab("Result");
    fireEvent.click(await screen.findByRole("radio", { name: /Approved for defense/ }));
    expect(screen.getByLabelText("Note (required, at least 12 characters)")).toBeInTheDocument();
    expect(screen.getByText("The panel's points are below the pass mark.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Returned for revision/ }));
    expect(screen.getByLabelText("Note (optional for this result)")).toBeInTheDocument();
  });

  it("shows a server refusal beside the note, with the dialog closed and the choice kept", async () => {
    renderDesk(chairRoutes({
      "POST /panel/check-runs/5/decision": apiError(409, "conflict", "This decision disagrees with the system's reading. Explain why in at least 10 characters."),
    }));
    await openTab("Result");
    fireEvent.click(await screen.findByRole("radio", { name: /Approved for defense/ }));
    fireEvent.change(screen.getByLabelText(/^Note/), { target: { value: "Ten chars!!" } });
    fireEvent.click(screen.getByRole("button", { name: "Record result" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("button").find((button) => /^Record/.test(button.textContent ?? ""))!);
    const message = await screen.findByText(/Explain why in at least 10 characters/);
    expect(message).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Note/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("radio", { name: /Approved for defense/ })).toBeChecked();
  });

  it("reopens a recorded result with a reason", async () => {
    const requests = renderDesk(chairRoutes({
      "/panel/check-runs/5/sheet": sheet({ ...SUBMITTED, is_chair: true, result_recorded: true }),
      "/panel/check-runs/5/report": report({ is_chair: true, result_recorded: true }, { result: RECORD }),
      "POST /panel/check-runs/5/reopen": report({ is_chair: true }, { result: null }),
    }));
    await openTab("Result");
    expect(screen.queryByRole("button", { name: "Record result" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Reopen/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Sheet 3 was scored on the wrong file." } });
    fireEvent.click(within(dialog).getAllByRole("button").filter((button) => /Reopen/.test(button.textContent ?? "")).at(-1)!);
    await waitFor(() => expect(requests.find((request) => request.path.endsWith("/reopen"))?.body).toEqual({
      reason: "Sheet 3 was scored on the wrong file.", expected_revision: 7,
    }));
  });
});

describe("the system's reading on the sheet tab", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the new rating bases: the panel's bar says where the manuscript stands, the system's is a suggestion", async () => {
    renderDesk({ "/panel/check-runs/5/sheet": sheet(SUBMITTED), "/panel/check-runs/5/report": report() });
    fireEvent.click(await screen.findByRole("button", { name: "The system's reading of this manuscript (read only)" }));
    const section = (await screen.findByRole("heading", { name: "Capstone Manuscript Format", level: 4 })).closest("section") as HTMLElement;
    expect(within(section).getByText("The panel")).toBeInTheDocument();
    expect(within(section).getByText("System's suggestion")).toBeInTheDocument();
    expect(within(section).getByText("System: 3 of 4 points, not yet confirmed")).toBeInTheDocument();
    expect(section).not.toHaveTextContent("%");
  });

  it("says no sheet is in yet while the panel is waiting", async () => {
    const base = report();
    renderDesk({
      "/panel/check-runs/5/sheet": sheet(SUBMITTED),
      "/panel/check-runs/5/report": report({}, { rubric_sections: [{ ...base.report.rubric_sections[0], rating_basis: "waiting", panel_points: null, panel_sheets: 0, panel_state: "waiting" }] }),
    });
    fireEvent.click(await screen.findByRole("button", { name: "The system's reading of this manuscript (read only)" }));
    expect(await screen.findByText("No submitted sheet yet")).toBeInTheDocument();
  });
});
