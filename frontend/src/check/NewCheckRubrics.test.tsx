import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RerunEstimateOut } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { NewCheckModal } from "./NewCheck";

const MANUSCRIPTS = {
  items: [{ id: 1, group_label: "Group Alpha", ingest_status: "done", created_at: "2026-11-27T01:00:00Z", latest_check_run_id: null, latest_check_run_status: null, program: null }],
  total: 1, page: 1, page_size: 200,
};
const GENERAL = { id: 9, rubric_family_id: "fam-g", version: 2, title: "Capstone Format", is_active: true, created_at: "2026-11-01T00:00:00Z", criteria_count: 2, report_count: 0, program: null };
const OUTCOMES = { ...GENERAL, id: 12, rubric_family_id: "fam-so", version: 1, title: "SO Research" };

function detail(item: typeof GENERAL, kind: "general" | "student_outcome") {
  return {
    ...item, kind, pass_mark: kind === "general" ? 75 : null, effective_pass_mark: kind === "general" ? 75 : 80,
    parse_status: "parsed", parse_issues: null, is_latest_version: true,
    criteria: [
      { id: item.id * 10, type: "semantic", text: "A", evidence: null, weight: 1, position: 0, scope: "paper" },
      { id: item.id * 10 + 1, type: "not_assessable", text: "B", evidence: null, weight: 1, position: 1, scope: "presentation" },
    ],
  };
}

function estimate(overrides: Partial<RerunEstimateOut> = {}, roles: Record<number, boolean> = { 9: true, 12: false }): RerunEstimateOut {
  return {
    items: [], total_estimated_calls: 7, manuscripts_with_no_estimate: 0,
    rubrics: Object.entries(roles).map(([id, counts]) => ({
      rubric_id: Number(id), title: Number(id) === 9 ? "Capstone Format" : "SO Research", ai_graded_criteria: 1, presentation_criteria: 1,
      counts_toward_readiness: counts, predicted_grading_calls: 3, predicted_grading_calls_worst_case: 8,
    })),
    predicted_calls_typical: 7, predicted_calls_worst_case: 19, calls_remaining: 150, daily_limit: 200,
    fits_remaining_quota: true, fits_typical: true, integrity_checks_included: true,
    ...overrides,
  };
}

function stub({ estimateFor, quotaMode = "live", estimateStatus = 200 }: {
  estimateFor?: (url: URL) => unknown;
  quotaMode?: "live" | "fake";
  estimateStatus?: number;
} = {}) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname === "/manuscripts") return json(MANUSCRIPTS);
    if (url.pathname === "/rubric-families") return json([GENERAL, OUTCOMES]);
    if (url.pathname === "/rubrics/9") return json(detail(GENERAL, "general"));
    if (url.pathname === "/rubrics/12") return json(detail(OUTCOMES, "student_outcome"));
    if (url.pathname === "/quota") return json({ mode: quotaMode, reset_at: "2026-11-28T16:00:00Z", calls_used: 50, daily_limit: 200, calls_remaining: 150 });
    if (url.pathname === "/check-runs/rerun-estimate") {
      return json(estimateFor ? estimateFor(url) : estimate(), estimateStatus);
    }
    if (url.pathname === "/check-runs" && init?.method === "POST") return json({ id: 77, status: "queued" }, 201);
    return json({ error: { code: "internal", message: "no handler" } }, 404);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

async function chooseBoth() {
  fireEvent.change(await screen.findByRole("combobox", { name: /manuscript/i }), { target: { value: "1" } });
  fireEvent.click(await screen.findByRole("checkbox", { name: /Capstone Format/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /SO Research/ }));
}

describe("New check: several rubrics", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("groups rubrics by kind with their pass mark and criteria, and defaults each role by kind", async () => {
    stub();
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await chooseBoth();
    expect(await screen.findByText("Student outcome rubrics")).toBeVisible();
    expect(screen.getByText("Pass mark: 75 out of 100")).toBeVisible();
    expect(screen.getByText("Pass mark: 80 out of 100, the default")).toBeVisible();
    // Each card splits its criteria into paper and presentation, in words beside the bar.
    const splits = screen.getAllByRole("group", { name: "Criteria by scope" });
    expect(splits).toHaveLength(2);
    for (const split of splits) expect(split).toHaveTextContent(/1 paper.*1 presentation/);
    const order = await screen.findByRole("region", { name: "Report order and roles" });
    await waitFor(() => expect(within(order).getAllByRole("radio", { name: "Reported only" })[1]).toBeChecked());
    expect(within(order).getAllByRole("radio", { name: "Counts toward readiness" })[0]).toBeChecked();
    expect(within(order).getByText("Primary rubric")).toBeVisible();
  });

  it("warns about a chosen rubric that has no levels with points", async () => {
    stub();
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await chooseBoth();
    // A chip on each card says it; the full consequence opens beside it.
    expect(await screen.findAllByText("No levels yet")).toHaveLength(2);
    const more = await screen.findAllByRole("button", { name: /^What no levels means for / });
    expect(more).toHaveLength(2);
    fireEvent.click(more[0]);
    expect(screen.getAllByText(/This rubric has no levels with points, so it will show no points or pass mark, and panel members will have nothing to score for it\./)[0]).toBeVisible();
  });

  it("refuses a selection where no rubric counts toward readiness, before asking the server", async () => {
    const fetcher = stub();
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await chooseBoth();
    const order = await screen.findByRole("region", { name: "Report order and roles" });
    await waitFor(() => expect(within(order).getAllByRole("radio", { name: "Reported only" })[1]).toBeChecked());
    const estimatesBefore = fetcher.mock.calls.filter(([url]) => String(url).includes("rerun-estimate")).length;
    fireEvent.click(within(order).getAllByRole("radio", { name: "Reported only" })[0]);
    expect(await screen.findByText(/At least one rubric must count toward readiness. Set one/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start check" })).toBeDisabled();
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("rerun-estimate")).length).toBe(estimatesBefore);
  });

  it("states the worst case and the typical cost when the selection fits, and starts with the order and roles shown", async () => {
    const fetcher = stub();
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await chooseBoth();
    expect(await screen.findByText(/Up to 19 of the 150 AI requests left today; a typical check like this uses about 7\./)).toBeVisible();
    const order = screen.getByRole("region", { name: "Report order and roles" });
    fireEvent.click(within(order).getByRole("button", { name: "Move SO Research up" }));
    fireEvent.click(within(order).getAllByRole("radio", { name: "Counts toward readiness" })[0]);
    const start = screen.getByRole("button", { name: "Start check" });
    await waitFor(() => expect(start).not.toBeDisabled());
    fireEvent.click(start);
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
    const body = JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body));
    expect(body).toEqual({ manuscript_id: 1, rubric_ids: [12, 9], rubric_roles: { 12: "counts", 9: "counts" } });
    // The changed role was priced too.
    const priced = fetcher.mock.calls.map(([url]) => new URL(String(url), "http://localhost"))
      .filter((url) => url.pathname === "/check-runs/rerun-estimate").pop()!;
    expect(priced.searchParams.getAll("rubric_ids")).toEqual(["12", "9"]);
    expect(priced.searchParams.getAll("counts_rubric_ids")).toEqual(["12"]);
    expect(priced.searchParams.get("manuscript_id")).toBe("1");
  });

  it("blocks Start when the worst case does not fit, and offers to remove a rubric", async () => {
    stub({ estimateFor: (url) => url.searchParams.getAll("rubric_ids").length > 1
      ? estimate({ calls_remaining: 12, fits_remaining_quota: false, fits_typical: true })
      : estimate({ calls_remaining: 12, predicted_calls_worst_case: 9, predicted_calls_typical: 3 }, { 9: true }) });
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await chooseBoth();
    expect(await screen.findByText("Not enough AI requests left today")).toBeVisible();
    expect(screen.getByText(/could need up to 19 AI requests and 12 are left/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start check" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove SO Research" }));
    expect(await screen.findByText(/Up to 9 of the 12 AI requests left today/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "Start check" })).not.toBeDisabled());
  });

  it("shows the server's refusal of a selection it will not run", async () => {
    stub({ estimateStatus: 422, estimateFor: () => ({ error: { code: "invalid_rubric_selection", message: "One check can apply at most 1 rubrics. Choose fewer, or run a second check for the rest.", details: { reason: "too_many_rubrics" } } }) });
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await chooseBoth();
    expect(await screen.findByText(/One check can apply at most 1 rubrics/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start check" })).toBeDisabled();
  });

  it("spends nothing and asks for no estimate in test mode", async () => {
    const fetcher = stub({ quotaMode: "fake" });
    renderWithProviders(<NewCheckModal onClose={() => {}} />);
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/quota"))).toBe(true));
    await chooseBoth();
    expect(await screen.findByText("Test mode: this check uses fixture responses and no AI requests.")).toBeVisible();
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("rerun-estimate"))).toBe(false);
  });
});
