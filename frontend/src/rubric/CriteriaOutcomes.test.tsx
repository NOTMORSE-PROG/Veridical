import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Rubric } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { SignalReviewCriteriaPage } from "./SignalReviewCriteria";

const RUBRIC: Rubric = {
  id: 5,
  rubric_family_id: "11111111-1111-1111-1111-111111111111",
  version: 2,
  title: "SO Research",
  parse_status: "parsed",
  parse_issues: null,
  is_active: false,
  is_latest_version: true,
  can_edit_criteria: true,
  revision: 4,
  program: null,
  kind: "student_outcome",
  pass_mark: null,
  effective_pass_mark: 80,
  criteria: [
    { id: 1, type: "semantic", text: "Findings are discussed against prior literature", evidence: null, weight: 1, position: 0, levels: null,
      scope: "paper", student_outcomes: [{ id: 71, code: "SO1", title: "Apply computing knowledge", so_set_id: 3 }] },
    { id: 2, type: "structural", text: "Clear delivery", evidence: null, weight: 1, position: 1, levels: null, scope: "paper", student_outcomes: [] },
  ],
};

const SETS = { items: [{ id: 3, title: "BSIT outcomes", program_id: null, program: null, program_ids: [], programs: [], created_at: "", updated_at: "", outcome_count: 2, tagged_criteria_count: 1 }], total: 1, page: 1, page_size: 50 };
const SET = { id: 3, title: "BSIT outcomes", program_id: null, program: null, program_ids: [], programs: [], created_at: "", updated_at: "", outcomes: [
  { id: 71, code: "SO1", title: "Apply computing knowledge", description: null, position: 0, tagged_criteria_count: 1 },
  { id: 72, code: "SO2", title: "Analyse a problem", description: null, position: 1, tagged_criteria_count: 0 },
] };

function stub(rubric: Rubric, onWrite: (url: URL, init: RequestInit) => unknown = () => rubric) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init?.method === "PUT") return json(onWrite(url, init));
    if (url.pathname === "/rubrics/5") return json(rubric);
    if (url.pathname === "/so-sets") return json(SETS);
    if (url.pathname === "/so-sets/3") return json(SET);
    return json({ error: { code: "internal", message: "no handler" } }, 404);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function renderPage() {
  return renderWithProviders(<SignalReviewCriteriaPage />, { route: "/rubric/5/review", path: "/rubric/:rubricId/review", authInstructorId: 1 });
}

describe("criteria review: scope and Student Outcome tags", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves a criterion's scope and tags with the criteria, and explains presentation criteria", async () => {
    const fetcher = stub(RUBRIC);
    renderPage();
    const paper = await screen.findByRole("radio", { name: "Presentation, criterion 2" });
    expect(screen.getAllByText("Presentation criteria are scored by the panel at the defense, never by the system.")).toHaveLength(2);
    fireEvent.click(paper);
    expect(screen.getByText("Presentation criteria are scored by the panel at the defense. The AI does not suggest a level for them.")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Type, criterion 2" })).toBeDisabled();
    expect(screen.getByText("Not used for presentation criteria.")).toBeVisible();

    const add = await screen.findByRole("combobox", { name: "Add outcome to criterion 2" });
    fireEvent.change(add, { target: { value: "72" } });
    expect(screen.getByRole("button", { name: "Remove SO2, BSIT outcomes, Analyse a problem from criterion 2" })).toBeVisible();
    // Chips and options name the set beside the code.
    expect(screen.getByRole("button", { name: "Remove SO2, BSIT outcomes, Analyse a problem from criterion 2" })).toHaveTextContent("SO2, BSIT outcomes");
    expect(within(screen.getByRole("combobox", { name: "Add outcome to criterion 1" })).getByRole("option", { name: "SO2, BSIT outcomes: Analyse a problem" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove SO1, BSIT outcomes, Apply computing knowledge from criterion 1" }));

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const [url, init] = fetcher.mock.calls.find(([, call]) => call?.method === "PUT")!;
    expect(String(url)).toContain("/rubrics/5/criteria");
    const body = JSON.parse(String(init!.body));
    expect(body.criteria.map((row: { scope: string; so_outcome_ids: number[] }) => [row.scope, row.so_outcome_ids]))
      .toEqual([["paper", []], ["presentation", [72]]]);
  });

  it("keeps tags editable on a version a check used, and saves only them, only for changed criteria", async () => {
    const locked = { ...RUBRIC, is_active: true, can_edit_criteria: false };
    const fetcher = stub(locked, () => ({ ...locked, criteria: locked.criteria.map((row) => row.id === 2
      ? { ...row, student_outcomes: [{ id: 72, code: "SO2", title: "Analyse a problem", so_set_id: 3 }] } : row) }));
    renderPage();
    // Two chips say what is locked and what is not; the reasons open on request.
    expect(await screen.findByText("Tags can still change")).toBeVisible();
    expect(screen.getByText("Criteria locked")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Why this version is read-only" }));
    expect(screen.getByText(/Student Outcome tags can still be changed here\. Finished reports keep/)).toBeVisible();
    expect(screen.queryByRole("textbox", { name: /Criterion text/ })).not.toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save outcome tags" });
    expect(save).toBeDisabled();
    fireEvent.change(await screen.findByRole("combobox", { name: "Add outcome to criterion 2" }), { target: { value: "72" } });
    expect(screen.getByText("1 criterion has unsaved tag changes.")).toBeVisible();
    fireEvent.click(save);
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const [url, init] = fetcher.mock.calls.find(([, call]) => call?.method === "PUT")!;
    expect(String(url)).toContain("/rubrics/5/outcome-tags");
    expect(JSON.parse(String(init!.body))).toEqual({ criteria: [{ criterion_id: 2, so_outcome_ids: [72] }] });
    expect(await screen.findByText(/Outcome tags saved for 1 criterion/)).toBeInTheDocument();
    expect(fetcher.mock.calls.some(([u]) => String(u).includes("/criteria"))).toBe(false);
  });

  it("says which criteria lost their tags in a new version, and why", async () => {
    stub({ ...RUBRIC, tag_carry_report: { from_rubric_id: 4, from_version: 1, carried_count: 3, not_carried_count: 2, not_carried: [
      { criterion_id: 11, text: "Abstract within 250 words", reason: "no_match" },
      { criterion_id: 12, text: "Uses APA", reason: "ambiguous" },
    ] } });
    renderPage();
    const notice = (await screen.findByText("Some outcome tags were not copied to this version")).closest(".signal-alert") as HTMLElement;
    expect(within(notice).getByText(/From version 1: 3 criteria kept their outcome tags, 2 did not/)).toBeVisible();
    expect(within(notice).getByText(/no criterion in this version has the same text/)).toBeVisible();
    expect(within(notice).getByText(/the same text appears more than once/)).toBeVisible();
  });

  it("points to Student Outcomes when no outcome set exists, and offers a retry when the list fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/rubrics/5") return new Response(JSON.stringify(RUBRIC), { status: 200 });
      if (path === "/so-sets") return new Response(JSON.stringify({ items: [], total: 0, page: 1, page_size: 50 }), { status: 200 });
      return new Response("{}", { status: 404 });
    }));
    const { unmount } = renderPage();
    expect((await screen.findAllByRole("link", { name: "Open Student Outcomes" }))[0]).toHaveAttribute("href", "/outcomes");
    unmount();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/rubrics/5") return new Response(JSON.stringify(RUBRIC), { status: 200 });
      return new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), { status: 503 });
    }));
    renderPage();
    expect((await screen.findAllByText(/Outcomes could not be loaded/))[0]).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Try again" }).length).toBeGreaterThan(0);
    // The rest of the card stays editable.
    expect(screen.getByRole("textbox", { name: "Criterion text, criterion 1" })).not.toBeDisabled();
  });
});
