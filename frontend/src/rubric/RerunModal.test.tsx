import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManuscriptListItem, RubricListItem } from "../api/types";
import { renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { RerunModal } from "./RerunModal";

const ACTIVE_FAMILY: RubricListItem[] = [
  {
    id: 9,
    rubric_family_id: "fam-1",
    version: 2,
    title: "TIP Rubric",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    criteria_count: 12,
    report_count: 3,
    program: null,
    program_ids: [],
    programs: [],
  },
];

function manuscript(overrides: Partial<ManuscriptListItem> = {}): ManuscriptListItem {
  return {
    id: 1,
    group_label: "G-11",
    original_filename: null,
    ingest_status: "done",
    ingest_failure_reason: null,
    ingest_failure_detail: null,
    created_at: "2026-01-01T00:00:00Z",
    latest_check_run_id: 7,
    latest_check_run_status: "done",
    latest_done_check_run_id: 7,
    latest_decision: null,
    latest_readiness: "ready",
    // Matches ACTIVE_FAMILY's own rubric_family_id by default -- tests
    // that need to exercise the cross-family exclusion override this
    // explicitly (see the dedicated test below).
    latest_done_rubric_family_id: "fam-1",
    escalations_awaiting_review: 0,
    program: null,
    ...overrides,
  };
}

function stubBase(overrides: Record<string, unknown> = {}) {
  return stubFetchByPath({
    "/manuscripts": { items: [manuscript()], total: 1, page: 1, page_size: 200 },
    "/rubric-families": ACTIVE_FAMILY,
    "/check-runs/rerun-estimate": { items: [], total_estimated_calls: 0, manuscripts_with_no_estimate: 0 },
    ...overrides,
  });
}

describe("RerunModal", () => {
  it("explains a requested deleted manuscript and excludes it from estimates and submissions", async () => {
    vi.stubGlobal("fetch", stubBase({ "/manuscripts": { items: [manuscript({ purged_at: "2026-10-28T01:00:00Z" })], total: 1, page: 1, page_size: 200 } }));
    renderWithProviders(<RerunModal initialManuscriptIds={[1]} onClose={() => {}} />);
    expect(await screen.findByText(/cannot be checked again because its stored file was deleted/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Run 0 manuscripts again" })).toBeDisabled();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("selects every eligible manuscript by default", async () => {
    vi.stubGlobal("fetch", stubBase());
    renderWithProviders(<RerunModal onClose={() => {}} />);
    const checkbox = await screen.findByRole("checkbox", { name: /Select all/ });
    expect(checkbox).toBeChecked();
    expect(screen.getByRole("button", { name: "Run 1 manuscript again" })).toBeEnabled();
  });

  it("deselecting a manuscript updates the confirm button count", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1 }), manuscript({ id: 2, group_label: "G-12", latest_check_run_id: 8, latest_done_check_run_id: 8 })],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    await screen.findByRole("button", { name: "Run 2 manuscripts again" });
    // Each row is a real <label>, so its checkbox has an accessible name
    // built from the row's own identity text.
    fireEvent.click(screen.getByRole("checkbox", { name: /G-12/ }));
    expect(await screen.findByRole("button", { name: "Run 1 manuscript again" })).toBeInTheDocument();
  });

  it("shows the honest empty state when nothing has ever been checked", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": { items: [], total: 0, page: 1, page_size: 200 },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(
      await screen.findByText("No manuscripts have been checked yet, so there's nothing to run again."),
    ).toBeInTheDocument();
  });

  it("excludes a manuscript with no completed run from the eligible set", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1, latest_done_check_run_id: null, latest_check_run_id: null, latest_check_run_status: null })],
          total: 1,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(
      await screen.findByText("No manuscripts have been checked yet, so there's nothing to run again."),
    ).toBeInTheDocument();
  });

  it("UX review finding (P1): excludes a manuscript checked only under an UNRELATED rubric family, never defaulting it to selected", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [
            manuscript({ id: 1, group_label: "Same family" }),
            manuscript({ id: 2, group_label: "Different family", latest_done_rubric_family_id: "fam-2" }),
          ],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    await screen.findByText("Same family");
    expect(screen.queryByText("Different family")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run 1 manuscript again" })).toBeInTheDocument();
  });

  it("UX review finding (P1): distinguishes 'nothing checked under this rubric' from 'nothing checked at all'", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1, latest_done_rubric_family_id: "fam-2" })],
          total: 1,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(
      await screen.findByText(
        "No manuscripts have been checked against TIP Rubric yet, so there's nothing to run again.",
      ),
    ).toBeInTheDocument();
  });

  it("UX review finding: discloses when a manuscript opened via a single row's Re-run action isn't eligible for the current family", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [
            manuscript({ id: 1, group_label: "Eligible one" }),
            manuscript({ id: 2, group_label: "Wrong family", latest_done_rubric_family_id: "fam-2" }),
          ],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} initialManuscriptIds={[2]} />);
    expect(
      await screen.findByText(
        "The manuscript you selected isn't included below: either it wasn't checked against TIP Rubric, or its program no longer matches this rubric's.",
      ),
    ).toBeInTheDocument();
    // Nothing preselected, since the requested one was excluded.
    expect(screen.getByRole("button", { name: "Run 0 manuscripts again" })).toBeInTheDocument();
  });

  it("V-071 (first-time-user review finding): the bulk-entry paragraph claims 'all manuscripts' are selected, and that's true here (opened with no initialManuscriptIds)", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1 }), manuscript({ id: 2, group_label: "G-12", latest_check_run_id: 8, latest_done_check_run_id: 8 })],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(
      await screen.findByText(
        "All manuscripts previously checked against TIP Rubric are selected by default. Deselect any you don't want to run again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Only the manuscript/)).not.toBeInTheDocument();
  });

  it("V-071 (first-time-user review finding, live-reproduced): opened via a single row's Re-run action, the paragraph says ONLY that manuscript is preselected, not 'all manuscripts'", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1 }), manuscript({ id: 2, group_label: "G-12", latest_check_run_id: 8, latest_done_check_run_id: 8 })],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} initialManuscriptIds={[1]} />);
    expect(
      await screen.findByText(
        "Only the manuscript you chose is selected by default. Select others below if you want to run them again too.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/All manuscripts previously checked/)).not.toBeInTheDocument();
    // The checkbox state backs up the sentence: only the requested row is checked.
    expect(screen.getByRole("button", { name: "Run 1 manuscript again" })).toBeInTheDocument();
  });

  it("UX review finding (P2): the Select all checkbox goes indeterminate on a partial selection, not indistinguishable from none selected", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1 }), manuscript({ id: 2, group_label: "G-12" })],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    const selectAll = (await screen.findByRole("checkbox", { name: "Select all" })) as HTMLInputElement;
    expect(selectAll.indeterminate).toBe(false); // both selected initially

    fireEvent.click(screen.getByRole("checkbox", { name: "G-12" }));
    await waitFor(() => expect(selectAll.indeterminate).toBe(true));
    expect(selectAll).not.toBeChecked();
  });

  it("shows the honest quota estimate once resolved", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/check-runs/rerun-estimate": {
          items: [{ manuscript_id: 1, estimated_calls: 4 }],
          total_estimated_calls: 4,
          manuscripts_with_no_estimate: 0,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    await screen.findByRole("button", { name: "Run 1 manuscript again" });
    expect(await screen.findByText(/Estimated AI usage:/)).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
  });

  it("discloses manuscripts with no estimate rather than silently dropping them from the total", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/check-runs/rerun-estimate": {
          items: [{ manuscript_id: 1, estimated_calls: null }],
          total_estimated_calls: 0,
          manuscripts_with_no_estimate: 1,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    await screen.findByRole("button", { name: "Run 1 manuscript again" });
    expect(
      await screen.findByText(/No AI usage estimate is available for the 1 selected manuscript/),
    ).toBeInTheDocument();
  });

  it("submits sequentially, shows real per-row status, and never fires a fake aggregate percentage", async () => {
    const postedRubricIds: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
        if (path === "/manuscripts") {
          return new Response(JSON.stringify({ items: [manuscript()], total: 1, page: 1, page_size: 200 }), { status: 200 });
        }
        if (path === "/rubric-families") return new Response(JSON.stringify(ACTIVE_FAMILY), { status: 200 });
        if (path === "/check-runs/rerun-estimate") {
          return new Response(
            JSON.stringify({ items: [{ manuscript_id: 1, estimated_calls: 2 }], total_estimated_calls: 2, manuscripts_with_no_estimate: 0 }),
            { status: 200 },
          );
        }
        if (path === "/check-runs" && init?.method === "POST") {
          const body = JSON.parse(init.body as string) as { manuscript_id: number; rubric_id: number };
          postedRubricIds.push(body.rubric_id);
          return new Response(
            JSON.stringify({
              id: 99,
              manuscript_id: body.manuscript_id,
              rubric_id: body.rubric_id,
              status: "queued",
              stage_status: null,
              queue_position: 2,
              started_at: null,
              finished_at: null,
              created_at: "2026-01-01T00:00:00Z",
            }),
            { status: 201 },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    const confirmButton = await screen.findByRole("button", { name: "Run 1 manuscript again" });
    fireEvent.click(confirmButton);

    expect(await screen.findByText("Submitted")).toBeInTheDocument();
    expect(screen.getByText("Check request accepted.")).toBeInTheDocument();
    expect(screen.queryByText(/Queue position|Starting now|started successfully/)).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Request submission finished. 1 check request accepted.");
    expect(postedRubricIds).toEqual([9]); // the active family's rubric id
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("runs again with every rubric of the last check at its active version, in the same roles", async () => {
    const families: RubricListItem[] = [
      ...ACTIVE_FAMILY,
      { ...ACTIVE_FAMILY[0], id: 14, rubric_family_id: "fam-so", title: "SO Research", version: 3 },
    ];
    const posted: unknown[] = [];
    const estimates: URL[] = [];
    const base = stubBase({
      "/manuscripts": { items: [manuscript({
        latest_done_rubric_ids: [5, 6],
        latest_done_rubric_family_ids: ["fam-1", "fam-so"],
        latest_done_rubric_roles: { 5: "counts", 6: "reported_only" },
      })], total: 1, page: 1, page_size: 200 },
      "/rubric-families": families,
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/check-runs/rerun-estimate") {
        estimates.push(url);
        return new Response(JSON.stringify({ items: [{ manuscript_id: 1, estimated_calls: 4 }], total_estimated_calls: 4, manuscripts_with_no_estimate: 0,
          predicted_calls_typical: 4, predicted_calls_worst_case: 11, calls_remaining: 100, fits_remaining_quota: true }), { status: 200 });
      }
      if (url.pathname === "/check-runs" && init?.method === "POST") {
        posted.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ id: 99, manuscript_id: 1, rubric_id: 9, status: "queued" }), { status: 201 });
      }
      return base(input, init);
    }));
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(await screen.findByText("Rubrics: TIP Rubric (counts toward readiness), SO Research (reported only).")).toBeVisible();
    expect(await screen.findByText(/Estimated AI usage for 2 rubrics: about/)).toBeVisible();
    expect(estimates.at(-1)?.searchParams.getAll("rubric_ids")).toEqual(["9", "14"]);
    expect(estimates.at(-1)?.searchParams.getAll("reported_only_rubric_ids")).toEqual(["14"]);
    fireEvent.click(screen.getByRole("button", { name: "Run 1 manuscript again" }));
    expect(await screen.findByText("Submitted")).toBeInTheDocument();
    expect(posted).toEqual([{ manuscript_id: 1, rubric_ids: [9, 14], rubric_roles: { 9: "counts", 14: "reported_only" } }]);
  });

  it("says what it does when opened from the Rubrics page", async () => {
    vi.stubGlobal("fetch", stubBase());
    renderWithProviders(<RerunModal fromRubric onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog", { name: "Check manuscripts again with this rubric" });
    expect(dialog).toHaveTextContent("Each chosen manuscript gets a new check; its earlier report stays as it was.");
  });

  it("keeps keyboard focus inside the dialog while the submitting footer replaces its trigger", async () => {
    let release: (value: Response) => void = () => {};
    const accepted = new Promise<Response>((resolve) => { release = resolve; });
    const base = stubBase();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
      return path === "/check-runs" && init?.method === "POST" ? accepted : base(input, init);
    }));
    renderWithProviders(<RerunModal onClose={() => {}} />);
    const trigger = await screen.findByRole("button", { name: "Run 1 manuscript again" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Run again" });
    try {
      await screen.findByRole("button", { name: "Submitting." });
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
      const heading = screen.getByRole("heading", { name: "Check request outcomes" });
      expect(heading).toHaveFocus();
      fireEvent.keyDown(heading, { key: "Tab" });
      expect(heading).toHaveFocus();
      fireEvent.keyDown(heading, { key: "Tab", shiftKey: true });
      expect(heading).toHaveFocus();
    } finally {
      release(Response.json({ id: 99, queue_position: null, status: "queued" }, { status: 201 }));
    }
    await screen.findByRole("button", { name: "Done" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    const heading = screen.getByRole("heading", { name: "Check request outcomes" });
    fireEvent.keyDown(heading, { key: "Tab" });
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
    heading.focus();
    fireEvent.keyDown(heading, { key: "Tab", shiftKey: true });
    expect(within(dialog).getByRole("button", { name: "Done" })).toHaveFocus();
  });

  it("leaves focus on an accepted progress link when the rest of the batch settles", async () => {
    let release: (value: Response) => void = () => {};
    const second = new Promise<Response>((resolve) => { release = resolve; });
    const base = stubBase({ "/manuscripts": { items: [manuscript(), manuscript({ id: 2, group_label: "G-12" })], total: 2, page: 1, page_size: 200 } });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
      if (path === "/check-runs" && init?.method === "POST") {
        return JSON.parse(init.body as string).manuscript_id === 1
          ? Promise.resolve(Response.json({ id: 99, status: "queued" }, { status: 201 })) : second;
      }
      return base(input, init);
    }));
    renderWithProviders(<RerunModal onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Run 2 manuscripts again" }));
    const progress = await screen.findByRole("link", { name: "View progress" });
    progress.focus();
    release(Response.json({ id: 100, status: "queued" }, { status: 201 }));
    await screen.findByRole("button", { name: "Done" });
    expect(progress).toHaveFocus();
  });

  it.each(["queued", "error"])("keeps the accepted progress receipt when the live manuscript list refetches as %s", async (outcome) => {
    let accepted = false;
    let manuscriptReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
      if (path === "/manuscripts") {
        manuscriptReads++;
        if (accepted && outcome === "error") return new Response("unavailable", { status: 500 });
        const item = manuscript(accepted ? { latest_check_run_status: "queued", latest_check_run_id: 99 } : {});
        return Response.json({ items: [item], total: 1, page: 1, page_size: 200 });
      }
      if (path === "/rubric-families") return Response.json(ACTIVE_FAMILY);
      if (path === "/check-runs/rerun-estimate") {
        return Response.json({ items: [], total_estimated_calls: 0, manuscripts_with_no_estimate: 0 });
      }
      if (path === "/check-runs" && init?.method === "POST") {
        accepted = true;
        return Response.json({ id: 99, queue_position: null, status: "queued" }, { status: 201 });
      }
      return new Response("not found", { status: 404 });
    }));
    renderWithProviders(<RerunModal onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Run 1 manuscript again" }));
    await waitFor(() => expect(manuscriptReads).toBeGreaterThan(1));
    expect(await screen.findByRole("link", { name: "View progress" })).toHaveAttribute("href", "/checks/99");
    expect(screen.queryByText(/nothing to run again/)).not.toBeInTheDocument();
  });

  it("a single unconfirmed request never aborts the batch, and retry resubmits only unconfirmed requests", async () => {
    let manuscript2Attempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
        if (path === "/manuscripts") {
          return new Response(
            JSON.stringify({
              items: [manuscript({ id: 1 }), manuscript({ id: 2, group_label: "G-12", latest_check_run_id: 8, latest_done_check_run_id: 8 })],
              total: 2,
              page: 1,
              page_size: 200,
            }),
            { status: 200 },
          );
        }
        if (path === "/rubric-families") return new Response(JSON.stringify(ACTIVE_FAMILY), { status: 200 });
        if (path === "/check-runs/rerun-estimate") {
          return new Response(JSON.stringify({ items: [], total_estimated_calls: 0, manuscripts_with_no_estimate: 0 }), { status: 200 });
        }
        if (path === "/check-runs" && init?.method === "POST") {
          const body = JSON.parse(init.body as string) as { manuscript_id: number };
          if (body.manuscript_id === 2) {
            manuscript2Attempts++;
            if (manuscript2Attempts === 1) {
              return new Response(
                JSON.stringify({ error: { code: "conflict", message: "This manuscript hasn't finished ingestion yet." } }),
                { status: 409 },
              );
            }
          }
          return new Response(
            JSON.stringify({
              id: 100 + body.manuscript_id,
              manuscript_id: body.manuscript_id,
              rubric_id: 9,
              status: "queued",
              stage_status: null,
              queue_position: null,
              started_at: null,
              finished_at: null,
              created_at: "2026-01-01T00:00:00Z",
            }),
            { status: 201 },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Run 2 manuscripts again" }));

    await screen.findByText("This manuscript hasn't finished ingestion yet.");
    expect(await screen.findByText("Submitted")).toBeInTheDocument(); // manuscript 1 still succeeded
    const retryButton = screen.getByRole("button", { name: "Retry 1 unconfirmed request" });
    expect(screen.getByRole("status")).toHaveTextContent("1 check request accepted. 1 request could not be confirmed.");
    retryButton.focus();
    fireEvent.click(retryButton);

    await waitFor(() => expect(screen.queryByRole("button", { name: /Retry.*unconfirmed/ })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Check request outcomes" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Request submission finished. 2 check requests accepted.");
    expect(screen.getAllByText("Check request accepted.")).toHaveLength(2);
    expect(screen.queryByText("Starting now.")).not.toBeInTheDocument();
    expect(manuscript2Attempts).toBe(2);
  });

  it("preselects only the given manuscript when opened from a single row's Re-run action", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/manuscripts": {
          items: [manuscript({ id: 1 }), manuscript({ id: 2, group_label: "G-12", latest_check_run_id: 8, latest_done_check_run_id: 8 })],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} initialManuscriptIds={[2]} />);
    expect(await screen.findByRole("button", { name: "Run 1 manuscript again" })).toBeInTheDocument();
  });

  it("shows a structural blocker, no action, when no active rubric exists", async () => {
    vi.stubGlobal("fetch", stubBase({ "/rubric-families": [] }));
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(
      await screen.findByText(
        "No rubric is active right now. Activate a rubric version before running manuscripts again.",
      ),
    ).toBeInTheDocument();
  });

  it("shows a real fetch-error state with retry", async () => {
    vi.stubGlobal(
      "fetch",
      stubBase({ "/manuscripts": new Response("err", { status: 500 }) }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your manuscripts.");
  });

  it("Cancel closes without submitting", async () => {
    const onClose = vi.fn();
    vi.stubGlobal("fetch", stubBase());
    renderWithProviders(<RerunModal onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("V-064 AC5: excludes a manuscript whose program no longer matches the active rubric's, never defaulting it to selected", async () => {
    const csFamily = [{ ...ACTIVE_FAMILY[0], program: "CS", program_ids: [1], programs: ["CS"] }];
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/rubric-families": csFamily,
        "/manuscripts": {
          items: [
            manuscript({ id: 1, group_label: "Matches CS", program: "CS" }),
            manuscript({ id: 2, group_label: "Now IT", program: "IT" }),
          ],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    await screen.findByText("Matches CS");
    expect(screen.queryByText("Now IT")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run 1 manuscript again" })).toBeInTheDocument();
  });

  it("V-064 AC3: a manuscript with no program set stays eligible for a program-set active rubric", async () => {
    const csFamily = [{ ...ACTIVE_FAMILY[0], program: "CS", program_ids: [1], programs: ["CS"] }];
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/rubric-families": csFamily,
        "/manuscripts": {
          items: [manuscript({ id: 1, group_label: "No program set", program: null })],
          total: 1,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} />);
    expect(await screen.findByText("No program set")).toBeInTheDocument();
  });

  it("V-064 AC5: a program-mismatched manuscript requested via a single row's Re-run action is disclosed, not silently dropped", async () => {
    const csFamily = [{ ...ACTIVE_FAMILY[0], program: "CS", program_ids: [1], programs: ["CS"] }];
    vi.stubGlobal(
      "fetch",
      stubBase({
        "/rubric-families": csFamily,
        "/manuscripts": {
          items: [
            manuscript({ id: 1, group_label: "Eligible one", program: "CS" }),
            manuscript({ id: 2, group_label: "Wrong program", program: "IT" }),
          ],
          total: 2,
          page: 1,
          page_size: 200,
        },
      }),
    );
    renderWithProviders(<RerunModal onClose={() => {}} initialManuscriptIds={[2]} />);
    expect(
      await screen.findByText(
        "The manuscript you selected isn't included below: either it wasn't checked against TIP Rubric, or its program no longer matches this rubric's.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run 0 manuscripts again" })).toBeInTheDocument();
  });
});
