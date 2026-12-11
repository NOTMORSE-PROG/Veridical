import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OriginalityOverview } from "../api/types";
import { LandingRoute } from "../pages/Landing";
import { SignInPage } from "../pages/SignIn";
import { renderWithProviders } from "../test/renderWithProviders";
import { OverviewPage } from "./Overview";

const ME = { id: 1, email: "instructor@demo.local", display_name: "Demo Instructor", onboarding_dismissed_at: "2026-01-01T00:00:00Z" };

const ACTIVE_RUBRIC = [{
  id: 9, rubric_family_id: "fam-1", version: 2, title: "Capstone Rubric", is_active: true,
  created_at: "2026-01-01T00:00:00Z", criteria_count: 24, report_count: 1, program: null, program_ids: [], programs: [],
}];

const STATS = {
  manuscripts_checked: 17,
  ready_count: 10,
  conditionally_ready_count: 4,
  not_ready_count: 1,
  needs_review_count: 2,
  escalations_awaiting_review: 2,
  escalation_rate: 0.2,
  escalation_budget: 0.2,
  system_underperforming: false,
  decided_count: 14,
  complete_queue_count: 14,
  ready_to_decide_count: 2,
  needs_attention_count: 3,
  checking_count: 0,
  not_checked_count: 1,
  weekly_finished_checks: [
    { week_start: "2026-11-02", finished_checks: 1 },
    { week_start: "2026-11-09", finished_checks: 0 },
    { week_start: "2026-11-16", finished_checks: 4 },
    { week_start: "2026-11-23", finished_checks: 2 },
  ],
};

const RUBRIC_PASS = {
  program: null,
  rubrics: [
    { rubric_family_id: "fam-1", title: "Capstone Rubric", kind: "general", pass_mark: 75, checks: 15, met: 9, not_met: 4, not_stated: 2, no_points_scale: 0 },
    { rubric_family_id: "fam-2", title: "SO Rubric", kind: "student_outcome", pass_mark: 80, checks: 6, met: 6, not_met: 0, not_stated: 0, no_points_scale: 0 },
    { rubric_family_id: "fam-3", title: "Unused Rubric", kind: "general", pass_mark: 80, checks: 0, met: 0, not_met: 0, not_stated: 0, no_points_scale: 0 },
  ],
};

const ORIGINALITY: OriginalityOverview = {
  summary: {
    manuscripts_checked: 17,
    compared: 15,
    partly_compared: { total: 1, reasons: [{ reason: "some_text_left_out", label: "Some text was left out", count: 1 }] },
    nothing_to_compare: { total: 2, reasons: [{ reason: "no_text", label: "No text could be compared", count: 2 }] },
    manuscripts_with_open_findings: 4,
    findings: { total: 9, open: 5, confirmed: 2, set_aside: 2 },
    findings_by_level: [{ level: "near_identical", label: "Near-identical wording", total: 9, open: 5, confirmed: 2, set_aside: 2 }],
    library: { records_now: 30, compared_against_min: 20, compared_against_max: 30 },
  },
  not_included: { total: 0, reasons: [] },
  distribution: [
    { band: "none", label: "None", min_passages: 0, max_passages: 0, manuscripts: 11 },
    { band: "low", label: "A few", min_passages: 1, max_passages: 4, manuscripts: 2 },
    { band: "medium", label: "Several", min_passages: 5, max_passages: 14, manuscripts: 1 },
    { band: "high", label: "Many", min_passages: 15, max_passages: null, manuscripts: 1 },
    { band: "not_compared", label: "Not compared", min_passages: null, max_passages: null, manuscripts: 2 },
  ],
  by_program: [
    { program: "BSCS", manuscripts_checked: 11, manuscripts_with_open_findings: 4 },
    { program: null, manuscripts_checked: 6, manuscripts_with_open_findings: 0 },
  ],
  top_matched_records: [
    { record: { manuscript_id: 12, label: "Smart Campus Parking", is_own: true, in_library: true }, manuscripts: 3, findings: 5 },
    { record: { manuscript_id: 41, label: "Library record #41", is_own: false, in_library: true }, manuscripts: 2, findings: 2 },
    { record: { manuscript_id: 77, label: "Library record #77", is_own: false, in_library: false }, manuscripts: 1, findings: 1 },
  ],
  manuscripts: { items: [], total: 0, page: 1, page_size: 1 },
};

const HIGH_LIST: OriginalityOverview = {
  ...ORIGINALITY,
  manuscripts: {
    items: [{
      manuscript_id: 5, check_run_id: 21, group_label: "Group Alpha", title: null, original_filename: "alpha.pdf",
      program: "BSCS", band: "high", band_label: "Many", matched_passage_count: 18, open_reuse_findings: 3,
      confirmed_reuse_findings: 0, set_aside_reuse_findings: 1, highest_level: { level: "near_identical", label: "Near-identical wording" },
      top_matched_records: [],
    }],
    total: 1, page: 1, page_size: 20,
  },
};

const LIVE_QUOTA = {
  mode: "live", key_state: "configured", key_source: "shared", quota_day: "2026-11-28", calls_used: 60,
  calls_remaining: 200, daily_limit: 260, cache_hits_today: 0, cache_hit_rate: null,
  reset_at: "2026-11-28T08:00:00Z", rpm_limit: 10,
};

type Handler = unknown | ((url: URL) => unknown);

function stub(overrides: Record<string, Handler> = {}) {
  const handlers: Record<string, Handler> = {
    "/auth/session": { instructor: ME },
    "/rubric-families": ACTIVE_RUBRIC,
    "/manuscripts": { items: [], total: 17, page: 1, page_size: 1 },
    "/stats": STATS,
    "/stats/rubrics": RUBRIC_PASS,
    "/stats/originality": (url: URL) => (url.searchParams.get("band") === "high" ? HIGH_LIST : ORIGINALITY),
    "/quota": LIVE_QUOTA,
    "/programs": [{ id: 1, name: "BSCS" }],
    "/panel-overview": { items: [], total: 0, page: 1, page_size: 200 },
    ...overrides,
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input.toString(), "http://localhost");
    const handler = handlers[url.pathname];
    if (handler === undefined) return new Response(JSON.stringify({ error: { code: "internal", message: "no handler" } }), { status: 404 });
    const body = typeof handler === "function" ? (handler as (url: URL) => unknown)(url) : handler;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function failing(status = 500) {
  return () => new Response(JSON.stringify({ error: { code: "internal", message: "down" } }), { status });
}

function renderOverview(route = "/overview") {
  return renderWithProviders(<OverviewPage />, { route, authInstructorId: 1 });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Overview blocks", () => {
  it("shows the five queue counts as links named with label, number and unit", async () => {
    stub();
    renderOverview();
    const needsYou = await screen.findByRole("link", { name: "Needs attention, 3 manuscripts" });
    expect(needsYou).toHaveAttribute("href", "/dashboard?queue=needs_review");
    expect(needsYou).toHaveClass("signal-stat-tile--emphasis");
    expect(screen.getByRole("link", { name: "Not checked, 1 manuscript" })).toHaveAttribute("href", "/dashboard?queue=not_checked");
    expect(screen.getByRole("link", { name: "In progress, 0 manuscripts" })).toHaveAttribute("href", "/dashboard?queue=checking");
    expect(screen.getByRole("link", { name: "With the panel, 2 manuscripts" })).toHaveAttribute("href", "/dashboard?queue=ready_to_decide");
    expect(screen.getByRole("link", { name: "Result recorded, 14 manuscripts" })).toHaveAttribute("href", "/dashboard?queue=complete");
  });

  it("does not emphasise Needs attention when nothing needs the instructor", async () => {
    stub({ "/stats": { ...STATS, needs_attention_count: 0 } });
    renderOverview();
    expect(await screen.findByRole("link", { name: "Needs attention, 0 manuscripts" })).not.toHaveClass("signal-stat-tile--emphasis");
  });

  it("draws the readiness donut with a takeaway, band counts and a table", async () => {
    stub();
    renderOverview();
    const card = (await screen.findByText("17 manuscripts checked; most are ready.")).closest("section")!;
    expect(within(card).getByRole("heading", { name: "Readiness of checked manuscripts" })).toBeInTheDocument();
    expect(within(card).getByText("1 manuscript has not been checked yet.")).toBeInTheDocument();
    const legend = card.querySelector<HTMLElement>(".signal-chart-donut__legend")!;
    for (const [band, count] of [["Ready", "10 manuscripts"], ["Conditionally Ready", "4 manuscripts"], ["Not Ready", "1 manuscript"], ["Needs Review", "2 manuscripts"]]) {
      const item = within(legend).getByText(band).closest("li")!;
      expect(item).toHaveTextContent(count);
    }
    const toggle = within(card).getByRole("button", { name: "View as table" });
    fireEvent.click(toggle);
    const table = within(card).getByRole("table", { name: "Readiness of checked manuscripts" });
    expect(within(table).getByRole("row", { name: "Ready 10" })).toBeInTheDocument();
  });

  it("says no band holds most when none has more than half", async () => {
    stub({ "/stats": { ...STATS, ready_count: 6, conditionally_ready_count: 5, not_ready_count: 4, needs_review_count: 2 } });
    renderOverview();
    expect(await screen.findByText("17 manuscripts checked; no single band holds most of them.")).toBeInTheDocument();
  });

  it("shows the originality cards from GET /stats/originality as bands and counts", async () => {
    stub();
    renderOverview();
    expect(await screen.findByRole("heading", { level: 2, name: "Originality and reuse" })).toBeInTheDocument();
    const bands = (await screen.findByRole("heading", { name: "Manuscripts by matched passages" })).closest("section")!;
    expect(within(bands).getByText("11 of 17 have no matched passage.")).toBeInTheDocument();
    expect(within(bands).getByText(/2 manuscripts were not compared: No text could be compared \(2\)\./)).toBeInTheDocument();
    expect(within(bands).getByRole("link", { name: "Many" })).toHaveAttribute("href", "/overview?band=high#originality-list");
    expect(within(bands).getByRole("link", { name: "Not compared" })).toHaveAttribute("href", "/overview?band=not_compared#originality-list");

    const records = screen.getByRole("heading", { name: "Most matched Library records" }).closest("section")!;
    expect(within(records).getByText("Top 3 by matched manuscripts.")).toBeInTheDocument();
    expect(within(records).getByRole("link", { name: "Library record #41" })).toHaveAttribute("href", "/library/41");
    // A record that left the Library is named but has no page to open.
    const recordBars = within(records).getByRole("list", { name: "Most matched Library records" });
    expect(within(recordBars).getByText("Library record #77").closest("a")).toBeNull();
    expect(within(records).getByRole("link", { name: "Open Library" })).toHaveAttribute("href", "/library");

    const programs = screen.getByRole("heading", { name: "By program" }).closest("section")!;
    expect(within(programs).getByRole("group", { name: "BSCS: 4 of 11" })).toBeInTheDocument();
    expect(within(programs).getByRole("link", { name: "Show 6 manuscripts in Not set" })).toHaveAttribute("href", "/overview?program=__unset__&list=open#originality-list");

    const findings = screen.getByRole("heading", { name: "Reuse findings by state" }).closest("section")!;
    expect(within(findings).getByText("5 of 9 reuse findings are still open.")).toBeInTheDocument();
    const stack = findings.querySelector<HTMLElement>(".signal-chart-stack")!;
    for (const [label, count] of [["Open", "5"], ["Confirmed", "2"], ["Set aside", "2"]]) {
      expect(within(stack).getByText(label).closest("li")).toHaveTextContent(`${count}${label}`);
    }
  });

  it("never prints a percentage anywhere on the page", async () => {
    stub();
    renderOverview();
    await screen.findByText("11 of 17 have no matched passage.");
    await screen.findByText(/200 of 260 left/);
    expect(document.body.textContent).not.toMatch(/%/);
  });

  it("opens the manuscripts behind a band in a list on the Overview", async () => {
    const fetchMock = stub();
    renderOverview();
    fireEvent.click(await screen.findByRole("link", { name: "Many" }));
    const list = await screen.findByRole("heading", { name: "Manuscripts in band Many" });
    const panel = list.closest("section")!;
    expect(await within(panel).findByRole("link", { name: "Group Alpha" })).toHaveAttribute("href", "/report/21");
    expect(within(panel).getByRole("row", { name: /Group Alpha.*BSCS Many 18 3 Near-identical wording/ })).toBeInTheDocument();
    const requested = fetchMock.mock.calls.map(([input]) => new URL(input.toString(), "http://localhost"))
      .filter((url) => url.pathname === "/stats/originality" && url.searchParams.get("band") === "high");
    expect(requested).toHaveLength(1);
    expect(requested[0].searchParams.get("page_size")).toBe("20");
    fireEvent.click(within(panel).getByRole("button", { name: "Close list" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Manuscripts in band Many" })).not.toBeInTheDocument());
  });

  it("draws one bar per rubric with met, below and waiting-for-the-panel counts as chips", async () => {
    stub();
    renderOverview();
    const rubric = (await screen.findByText("1 of 2 rubrics have a manuscript below its pass mark.")).closest("section")!;
    expect(within(rubric).getByRole("heading", { name: "Rubric pass marks" })).toBeInTheDocument();
    const bar = within(rubric).getByRole("group", { name: "Capstone Rubric, pass mark 75 out of 100" });
    for (const [label, count] of [["Met", "9"], ["Below the pass mark", "4"], ["Waiting for the panel", "2"]]) {
      expect(within(bar).getByText(label).closest("li")).toHaveTextContent(`${count}${label}`);
    }
    expect(bar.querySelector(".signal-chart-legend--chips")).not.toBeNull();
    expect(within(bar).queryByText(/not stated yet/i)).toBeNull();
    // A rubric no checked manuscript used has no bar, only a table row.
    expect(within(rubric).queryByRole("group", { name: /Unused Rubric/ })).not.toBeInTheDocument();
    // The explanation is behind a disclosure, not on the surface.
    const about = within(rubric).getByRole("button", { name: "About these counts" });
    expect(about).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(within(rubric).getByRole("button", { name: "View as table" }));
    const table = within(rubric).getByRole("table", { name: "Rubric pass marks" });
    expect(within(table).getByRole("row", { name: "Unused Rubric 80 out of 100 0 0 0 0" })).toBeInTheDocument();
  });

  it("says no result is stated while every count waits for confirmed points", async () => {
    stub({ "/stats/rubrics": { program: null, rubrics: [{ ...RUBRIC_PASS.rubrics[0], met: 0, not_met: 0, not_stated: 15 }] } });
    renderOverview();
    expect(await screen.findByText("No result stated yet: the panel's sheets are still to come.")).toBeInTheDocument();
  });

  it("shows checks finished per week as a line with a one-sentence summary and a table", async () => {
    stub();
    renderOverview();
    const summary = await screen.findByText("7 checks finished in 4 weeks. Most in a week: 4.");
    const block = summary.closest(".signal-overview__activity") as HTMLElement;
    expect(within(block).getByRole("heading", { name: "Checks finished per week" })).toBeInTheDocument();
    fireEvent.click(within(block).getByRole("button", { name: "View as table" }));
    expect(within(block).getByRole("row", { name: /Week of (16 Nov|Nov 16) 4/ })).toBeInTheDocument();
  });

  it("narrows every block but the AI meter with the page's Program filter", async () => {
    const fetchMock = stub();
    renderOverview("/overview?program=BSCS");
    const select = await screen.findByLabelText("Program");
    expect(select).toHaveValue("BSCS");
    await screen.findByText("Whole account, not filtered by program.");
    await screen.findByText("7 checks finished in BSCS in 4 weeks. Most in a week: 4.");
    const urls = fetchMock.mock.calls.map(([input]) => new URL(input.toString(), "http://localhost"));
    const sent = (path: string) => urls.filter((url) => url.pathname === path);
    await waitFor(() => expect(sent("/stats/rubrics").some((url) => url.searchParams.get("program") === "BSCS")).toBe(true));
    expect(sent("/stats").every((url) => url.searchParams.get("program") === "BSCS")).toBe(true);
    expect(sent("/stats/originality").every((url) => url.searchParams.get("scope_program") === "BSCS")).toBe(true);
    expect(sent("/panel-overview").every((url) => url.searchParams.get("program") === "BSCS")).toBe(true);
    expect(screen.getByRole("link", { name: "Needs attention, 3 manuscripts" })).toHaveAttribute("href", "/dashboard?queue=needs_review&program=BSCS");
  });

  it("counts panel score sheets on each group's latest finished check", async () => {
    stub({ "/panel-overview": { total: 2, page: 1, page_size: 200, items: [
      { group_id: 1, group_name: "Alpha", latest_check: { check_run_id: 9, finished_at: null, sheets: [
        { panelist_id: 1, state: "submitted" }, { panelist_id: 2, state: "draft" }, { panelist_id: 3, state: "not_started" }] },
        panelists: [1, 2, 3].map((id) => ({ panelist_id: id, display_name: `P${id}`, deactivated_at: null })) },
      { group_id: 2, group_name: "Beta", latest_check: null, panelists: [{ panelist_id: 4, display_name: "P4", deactivated_at: null }] },
    ] } });
    renderOverview();
    const panel = (await screen.findByText("1 of 3 sheets submitted on the latest checks of 1 group.")).closest("section")!;
    expect(within(panel).getByRole("heading", { name: "Panel score sheets" })).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Open Panel" })).toHaveAttribute("href", "/panel");
  });

  it("says when no panel has a finished check to score", async () => {
    stub();
    renderOverview();
    expect(await screen.findByText("No panelists are assigned to a group with a finished check yet.")).toBeInTheDocument();
  });

  it("shows the AI request meter with the shell's numbers and a link to the budget", async () => {
    stub();
    renderOverview();
    const card = (await screen.findByText(/^200 of 260 left\. Resets /)).closest("section")!;
    expect(within(card).getByRole("heading", { name: "AI requests today" })).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Open AI budget" })).toHaveAttribute("href", "/settings#quota-heading");
  });

  it("replaces the meter with a sentence in test mode", async () => {
    stub({ "/quota": { ...LIVE_QUOTA, mode: "fake" } });
    renderOverview();
    expect(await screen.findByText("Test mode is on. These figures are not live provider usage.")).toBeInTheDocument();
    expect(screen.queryByText(/200 of 260 left/)).not.toBeInTheDocument();
  });

  it("says there is nothing to compare against when the Library is empty", async () => {
    stub({
      "/stats/originality": {
        ...ORIGINALITY,
        summary: { ...ORIGINALITY.summary, compared: 0, library: { records_now: 0, compared_against_min: null, compared_against_max: null } },
      },
    });
    renderOverview();
    expect(await screen.findByText("Nothing in the Library to compare against. Originality checks need Library manuscripts.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Manuscripts by matched passages" })).not.toBeInTheDocument();
  });
});

describe("Overview first use", () => {
  it("shows one first-use panel and no charts on an empty account", async () => {
    stub({ "/rubric-families": [], "/manuscripts": { items: [], total: 0, page: 1, page_size: 1 } });
    renderOverview();
    expect(await screen.findByRole("heading", { name: "Start with a rubric" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload a rubric" })).toHaveClass("signal-button--brand");
    expect(screen.getByRole("navigation", { name: "Process for this manuscript" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Needs attention/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Readiness of checked manuscripts" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start a check" })).not.toBeInTheDocument();
  });

  it("asks for the first manuscript once a rubric is confirmed", async () => {
    stub({ "/manuscripts": { items: [], total: 0, page: 1, page_size: 1 } });
    renderOverview();
    expect(await screen.findByRole("heading", { name: "Add your first manuscript" })).toBeInTheDocument();
    expect(screen.getByText("Your rubric is ready. Add a manuscript to run the first check.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add manuscript" })).toHaveClass("signal-button--brand");
  });
});

describe("Overview errors", () => {
  it("names the failed queue counts and readiness and retries without a reload", async () => {
    let calls = 0;
    stub({ "/stats": () => (++calls <= 1 ? failing()() : STATS) });
    renderOverview();
    expect(await screen.findByText("Queue counts could not be loaded")).toBeInTheDocument();
    expect(screen.getByText("Readiness of checked manuscripts could not be loaded")).toBeInTheDocument();
    // The rest of the page stays usable.
    expect(await screen.findByText("11 of 17 have no matched passage.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    expect(await screen.findByRole("link", { name: "Needs attention, 3 manuscripts" })).toBeInTheDocument();
  });

  it("names the failed originality block and keeps the others", async () => {
    stub({ "/stats/originality": failing() });
    renderOverview();
    expect(await screen.findByText("Originality and reuse could not be loaded")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Needs attention, 3 manuscripts" })).toBeInTheDocument();
  });

  it("names the failed AI request block", async () => {
    stub({ "/quota": failing() });
    renderOverview();
    expect(await screen.findByText("AI requests today could not be loaded")).toBeInTheDocument();
  });
});

describe("Landing after sign-in", () => {
  function renderAt(entry: string | { pathname: string; state?: unknown }, element: React.ReactElement, path: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const router = createMemoryRouter([
      { path, element },
      { path: "/overview", element: <p>Overview page</p> },
      { path: "/dashboard", element: <p>Manuscripts page</p> },
    ], { initialEntries: [entry] });
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  }

  it("sends a signed-in visitor of the public page to the Overview", async () => {
    stub();
    renderAt("/", <LandingRoute />, "/");
    expect(await screen.findByText("Overview page")).toBeInTheDocument();
  });

  it("lands on the Overview after a sign-in with no page asked for", async () => {
    let signedIn = false;
    stub({
      "/auth/session": () => (signedIn ? { instructor: ME } : { instructor: null }),
      "/auth/login": () => { signedIn = true; return ME; },
    });
    renderAt("/signin", <SignInPage />, "/signin");
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "instructor@demo.local" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Overview page")).toBeInTheDocument();
    expect(screen.queryByText("Manuscripts page")).not.toBeInTheDocument();
  });
});
