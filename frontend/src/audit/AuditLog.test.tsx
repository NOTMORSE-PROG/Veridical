import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ME_QUERY_KEY } from "../auth/useAuth";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders as renderAppWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { AuditLogPage } from "./AuditLog";

function renderWithProviders(...args: Parameters<typeof renderAppWithProviders>) {
  return renderAppWithProviders(args[0], { authInstructorId: 1, ...args[1] });
}

// One semantic desktop table exposes each saved event once.

const PAGE = {
  items: [
    {
      id: 42,
      event_type: "llm_call",
      check_run_id: 7,
      manuscript_group_label: "G-11",
      prompt_type: "semantic_grading",
      prompt_version: "v1",
      agreement_score: 0.667,
      created_at: "2026-07-25T14:05:00Z",
    },
    {
      id: 41,
      event_type: "escalation_resolved",
      check_run_id: 7,
      manuscript_group_label: "G-11",
      prompt_type: null,
      prompt_version: null,
      agreement_score: 0.667,
      created_at: "2026-07-25T14:18:00Z",
    },
  ],
  total: 2,
  page: 1,
  page_size: 25,
};

const DETAIL = {
  ...PAGE.items[0],
  input_hash: "abc123",
  payload: { prompt_type: "semantic_grading", prompt: "Grade this...", response: { verdicts: [] } },
};

describe("AuditLogPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names what an account or set event is about, never a bare id", async () => {
    const rows = [
      { ...PAGE.items[1], id: 51, event_type: "panel_assignment_changed", check_run_id: null, manuscript_group_label: null, subject_label: "Team Atlas" },
      { ...PAGE.items[1], id: 50, event_type: "panelist_created", check_run_id: null, manuscript_group_label: null, subject_label: "Prof. Reyes" },
      { ...PAGE.items[1], id: 49, event_type: "group_details_edited", check_run_id: null, manuscript_group_label: null, subject_label: "a group that no longer exists" },
    ];
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: rows, total: 3 }, "/audit/51": { ...rows[0], input_hash: null, manuscript_original_filename: null, payload: { group_id: 12, added: [3], removed: [] } } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=51" });
    expect((await screen.findAllByText(/Team Atlas/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Group panel changed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Panel member added").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/a group that no longer exists/).length).toBeGreaterThan(0);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("About")).toBeInTheDocument();
    expect(within(dialog).getAllByText("Team Atlas").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/Group #\d/);
  });

  it.each(["real", "fake", "unknown"])("preserves cached requested identity and %s serving provenance in the technical record", async mode => {
    const row = { ...PAGE.items[0], event_type: "llm_cache_hit", llm_execution_mode: mode };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/42": {
      ...DETAIL, ...row, payload: { ...DETAIL.payload, model: "stored-requested",
        model_version: mode === "unknown" ? null : "stored-provider-version" },
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=42" });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByText("Technical record for reproducibility"));
    expect(await within(dialog).findByText("Requested model: stored-requested")).toBeVisible();
    const expected = mode === "fake" ? "Not applicable: test-mode response" : mode === "unknown" ? "Not recorded" : "stored-provider-version";
    expect(within(dialog).getByText(`Provider-reported model version of cached response: ${expected}`)).toBeVisible();
    expect(within(dialog).getByText("This entry reused a stored response. No new generation is recorded by this event.")).toBeVisible();
  });

  it("BUG-463: identifies an actual-shaped recorded revision as an instructor action and shows its performer", async () => {
    const row = { ...PAGE.items[1], id: 398, event_type: "judgment_revised", check_run_id: 25, created_at: "2026-10-24T03:10:34.869928Z" };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/398": {
      ...row, payload: { judgment: { schema_version: 1, action: "judgment_revised", check_run_id: 25,
        criterion_id: 40, check_result_id: 214, performed_by: 5,
        assessment_revision_before: 1, assessment_revision_after: 2,
        before: { judgment_revision: 1, actor_id: 5, resolution_type: "mark_fail", outcome: "failed", score: 0,
          level: null, reason: "The design evidence is missing.", provenance: "recorded", recorded_at: "2026-10-24T03:09:39.748868Z" },
        after: { judgment_revision: 2, actor_id: 5, resolution_type: "mark_fail", outcome: "failed", score: 0,
          level: null, reason: "The recorded revision clarifies the missing architecture evidence.",
          provenance: "recorded", recorded_at: "2026-10-24T03:10:34.869928Z" } } },
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=398" });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Instructor #5")).toBeVisible();
    expect(screen.queryByText("Automated:")).not.toBeInTheDocument();
    expect(screen.getAllByText("Instructor action:").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("The recorded revision clarifies the missing architecture evidence.")).toBeVisible();
    expect(within(dialog).getByText("The design evidence is missing.")).toBeVisible();
    expect(within(dialog).getByText("Technical record for reproducibility").parentElement).not.toHaveAttribute("open");
  });

  it("identifies the first judgment on an assessed criterion as an instructor action", async () => {
    const row = { ...PAGE.items[1], id: 399, event_type: "judgment_recorded", check_run_id: 25, created_at: "2026-10-24T03:10:34.869928Z" };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/399": {
      ...row, payload: { judgment: { schema_version: 2, action: "judgment_recorded", check_run_id: 25,
        criterion_id: 40, check_result_id: 214, performed_by: 5, before: null,
        assessment_revision_before: 0, assessment_revision_after: 1,
        original_assessment: { kind: "semantic", original_outcome: "passed", original_score: 100, original_level: null },
        after: { judgment_revision: 1, actor_id: 5, resolution_type: "mark_fail", outcome: "failed", score: 0,
          level: null, reason: "I inspected the design evidence before recording this judgment.",
          provenance: "recorded", recorded_at: row.created_at } } },
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=399" });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Instructor #5")).toBeVisible();
    expect(screen.getAllByText("Instructor action:").length).toBeGreaterThan(0);
    expect(within(dialog).getByText("Original automated assessment")).toBeVisible();
    expect(within(dialog).getByText("Meets criterion")).toBeVisible();
    expect(within(dialog).getByText("Does not meet")).toBeVisible();
    expect(within(dialog).getByText("I inspected the design evidence before recording this judgment.")).toBeVisible();
    expect(within(dialog).getByText("Technical record for reproducibility").parentElement).not.toHaveAttribute("open");
  });

  it.each(["judgment_revised", "judgment_recorded", "future_review_event", "library_entry_removed"])(
    "BUG-463: never groups adjacent %s records as known automated activity", async event_type => {
      const items = [398, 397].map(id => ({ ...PAGE.items[1], id, event_type }));
      vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items } }));
      renderWithProviders(<AuditLogPage />, { route: "/audit" });
      await screen.findByRole("table");
      expect(screen.getAllByRole("button", { name: /^View details for entry #/ })).toHaveLength(2);
      expect(screen.queryByText("Automated:")).not.toBeInTheDocument();
      expect(screen.queryByText("Grouped entries")).not.toBeInTheDocument();
    },
  );

  it("names checks in event labels the way the rest of the product does", async () => {
    const rows = [
      { ...PAGE.items[0], id: 50, event_type: "statistical_forensics_source_scope_recorded", prompt_type: null },
      { ...PAGE.items[0], id: 51, event_type: "statistical_forensics_check_computed", prompt_type: null },
    ];
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: rows, total: 2 } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    expect(await screen.findByText("Statistical checks source scope recorded")).toBeInTheDocument();
    expect(screen.queryByText(/forensics/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View details for entry #50" })).toBeInTheDocument();
  });

  it("shows the actual historical Return and full reason without expanding Technical", async () => {
    const row = { ...PAGE.items[0], event_type: "report_decided", prompt_type: null };
    const note = "SANDBOX stored reason <img src='private'> & αβ";
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/42": {
      ...row, payload: { instructor_id: 1, decision: "returned", note, status: "needs_review",
        pending_criteria: [{ criterion_id: 35, check_result_id: 178, outcome: "escalated" }] },
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    fireEvent.click((await screen.findAllByRole("button", { name: /^View details for entry #/ }))[0]);
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText("Returned for revision")).toBeVisible();
    expect(within(dialog).getByText(note)).toBeVisible();
    expect(within(dialog).getByText("1 recorded item.")).toBeVisible();
    expect(within(dialog).getByText("You")).toBeVisible();
    expect(within(dialog).getByText("Technical record for reproducibility").parentElement).not.toHaveAttribute("open");
    expect(dialog.querySelector("img")).toBeNull();
  });

  it("keeps the historical named-level gap explicit and does not attribute another actor to the reader", async () => {
    const row = { ...PAGE.items[1], id: 328 };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/328": {
      ...row, payload: { instructor_id: 2, resolution: "mark_level", criterion_id: 35, check_result_id: 178, new_score: 50, ai_majority_verdict: "Proficient", reason: "SANDBOX actual recorded judgment reason." },
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    fireEvent.click((await screen.findAllByRole("button", { name: /^View details for entry #/ }))[0]);
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText(/selected level name is unavailable/)).toBeVisible();
    expect(within(dialog).getByText("Instructor #2")).toBeVisible();
    expect(within(dialog).getByText("SANDBOX actual recorded judgment reason.")).toBeVisible();
    expect(within(dialog).queryByText("Satisfactory")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("You")).not.toBeInTheDocument();
  });

  it("BUG-559: shows a confirmed finding as a recorded person's action, not an unknown origin", async () => {
    const row = { ...PAGE.items[0], id: 972, check_run_id: 32, event_type: "flag_finding_confirmed", prompt_type: null, prompt_version: null };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/972": {
      ...row, input_hash: null,
      payload: { flag_id: 558, check_result_id: 140, instructor_id: 1, note: null, severity: "low", batch_id: "4cf3cfeb", batch_selected_count: 2 },
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=972" });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("You")).toBeVisible();
    expect(within(dialog).queryByText("Not established by this entry.")).not.toBeInTheDocument();
    expect(screen.getAllByText("Finding confirmed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Instructor or panel action:", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Origin unavailable/)).not.toBeInTheDocument();
    expect(screen.queryByText("Flag finding confirmed")).not.toBeInTheDocument();
  });

  it("names the panel member who acted on a finding, from the roster", async () => {
    const row = { ...PAGE.items[0], id: 973, check_run_id: 32, event_type: "flag_overridden", prompt_type: null, prompt_version: null };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/973": {
      ...row, input_hash: null,
      payload: { flag_id: 558, instructor_id: 9, actor_id: 9, actor_role: "panelist", owner_instructor_id: 1, reason: "Checked against the table." },
    }, "/panelists": { items: [{ id: 9, email: "m@example.test", display_name: "Maria Cruz", created_at: "2026-12-01T00:00:00Z", deactivated_at: null, has_password: true, invite_state: "accepted", invite_expires_at: null }], total: 1, page: 1, page_size: 100 } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=973" });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Panel member Maria Cruz")).toBeVisible();
    expect(within(dialog).queryByText("You")).not.toBeInTheDocument();
  });

  it("says the panel chair recorded a result and which sheets were still missing", async () => {
    const row = { ...PAGE.items[0], id: 974, check_run_id: 32, event_type: "report_decided", prompt_type: null, prompt_version: null };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/974": {
      ...row, input_hash: null,
      payload: { instructor_id: 9, actor_id: 9, actor_role: "panel_chair", decision: "returned", note: "Revise chapter 3.", missing_sheets: ["Ana Reyes"], status: "conditionally_ready", pending_criteria: [] },
    }, "/panelists": { items: [], total: 0, page: 1, page_size: 100 } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=974" });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Result recorded by the panel chair")).toBeVisible();
    expect(within(dialog).getByText("Panel chair #9")).toBeVisible();
    expect(within(dialog).getByText("Ana Reyes")).toBeVisible();
  });

  it("opening and closing Detail preserves the selected Audit page", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, page: 2, total: 60 }, "/audit/42": DETAIL }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?page=2" });
    expect(await screen.findByText("Page 2 of 3")).toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    await screen.findByRole("dialog");
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.getByText("Page 2 of 3")).toBeVisible();
  });

  it.each([401, 403, 404])("hides both cached ordinary and raw private detail after terminal %s", async status => {
    let client!: QueryClient;
    let denied = false;
    function Probe() { client = useQueryClient(); return <AuditLogPage />; }
    const privateDetail = { ...DETAIL, event_type: "report_decided", payload: { decision: "returned", note: "PRIVATE-OLD-DECISION-REASON", instructor_id: 1 } };
    const fetcher = stubFetchByPath({ "/audit": PAGE, "/audit/42": privateDetail });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (denied && String(input).endsWith("/audit/42")) return new Response(JSON.stringify({ error: { code: "not_found", message: "This entry is unavailable." } }), { status });
      return fetcher(input);
    }));
    renderWithProviders(<Probe />, { route: "/audit?detail=42" });
    expect(await screen.findByText("PRIVATE-OLD-DECISION-REASON")).toBeVisible();
    denied = true;
    await client.invalidateQueries({ queryKey: ["audit-log"] });
    expect(await screen.findByText("This entry is unavailable.")).toBeVisible();
    expect(screen.queryByText("PRIVATE-OLD-DECISION-REASON")).not.toBeInTheDocument();
    expect(screen.queryByText(/"note": "PRIVATE-OLD-DECISION-REASON"/)).not.toBeInTheDocument();
  });

  it("qualifies a retained same-entry 503 snapshot instead of presenting it as a current read", async () => {
    let client!: QueryClient;
    let unavailable = false;
    function Probe() { client = useQueryClient(); return <AuditLogPage />; }
    const fetcher = stubFetchByPath({ "/audit": PAGE, "/audit/42": { ...DETAIL, event_type: "report_decided", payload: { decision: "returned", note: "Authorized last loaded reason." } } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => unavailable && String(input).endsWith("/audit/42")
      ? new Response(JSON.stringify({ error: { code: "api_down", message: "Temporarily unavailable." } }), { status: 503 }) : fetcher(input)));
    renderWithProviders(<Probe />, { route: "/audit?detail=42" });
    expect(await screen.findByText("Authorized last loaded reason.")).toBeVisible();
    unavailable = true;
    await client.invalidateQueries({ queryKey: ["audit-log"] });
    expect(await screen.findByText(/Last loaded entry/)).toBeVisible();
    expect(screen.getByText("Authorized last loaded reason.")).toBeVisible();
  });

  it.each(["heading", "newer focus", "closed"])("hands Retry focus to its persistent heading and preserves %s on late completion", async intent => {
    let release!: (response: Response) => void;
    let requested = 0;
    const fetcher = stubFetchByPath({ "/audit": PAGE });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).endsWith("/audit/42")) return fetcher(input);
      if (requested++ === 0) return new Response(JSON.stringify({ error: { code: "api_down", message: "Controlled unavailable entry." } }), { status: 503 });
      return new Promise<Response>(resolve => { release = resolve; });
    }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=42" });
    const retry = await screen.findByRole("button", { name: "Retry history entry" });
    retry.focus(); fireEvent.click(retry);
    const heading = screen.getByRole("heading", { name: "History entry #42" });
    expect(heading).toHaveFocus();
    const close = screen.getAllByRole("button", { name: "Close" })[0];
    if (intent === "newer focus") close.focus();
    else if (intent === "closed") fireEvent.click(close);
    await waitFor(() => expect(release).toBeDefined());
    release(new Response(JSON.stringify(DETAIL)));
    if (intent === "closed") {
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByRole("heading", { name: "History" })).toHaveFocus();
    } else {
      await screen.findByText(/VERIDICAL completed/);
      expect(intent === "heading" ? heading : close).toHaveFocus();
    }
  });

  it.each([401, 403, 404])("hides cached private list metadata after a terminal list %s", async status => {
    let client!: QueryClient;
    let denied = false;
    function Probe() { client = useQueryClient(); return <AuditLogPage />; }
    const fetcher = stubFetchByPath({ "/audit": { ...PAGE, items: [{ ...PAGE.items[0], manuscript_group_label: "PRIVATE-OLD-GROUP" }] } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => denied && String(input).includes("/audit?")
      ? new Response(JSON.stringify({ error: { code: "not_found", message: "Private list unavailable." } }), { status }) : fetcher(input)));
    renderWithProviders(<Probe />, { route: "/audit" });
    expect((await screen.findAllByText(/PRIVATE-OLD-GROUP/)).length).toBeGreaterThan(0);
    denied = true;
    await client.invalidateQueries({ queryKey: ["audit-log"] });
    await waitFor(() => expect(screen.queryByText(/PRIVATE-OLD-GROUP/)).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /^View details for entry #/ })).not.toBeInTheDocument();
  });

  it("revokes old private content immediately when the authenticated reader changes", async () => {
    let client!: QueryClient;
    let secondReader = false;
    function Probe() { client = useQueryClient(); return <AuditLogPage />; }
    const fetcher = stubFetchByPath({ "/audit": PAGE, "/audit/42": { ...DETAIL, event_type: "report_decided", payload: { decision: "returned", note: "FIRST-READER-PRIVATE" } } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => secondReader && String(input).endsWith("/audit/42")
      ? new Response(JSON.stringify({ error: { code: "not_found", message: "No owned entry." } }), { status: 404 }) : fetcher(input)));
    renderWithProviders(<Probe />, { route: "/audit?detail=42" });
    expect(await screen.findByText("FIRST-READER-PRIVATE")).toBeVisible();
    secondReader = true;
    client.setQueryData(ME_QUERY_KEY, { id: 2 });
    await waitFor(() => expect(screen.queryByText("FIRST-READER-PRIVATE")).not.toBeInTheDocument());
    expect(await screen.findByText("No owned entry.")).toBeVisible();
  });

  it("lists history entries with their labels", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    expect((await screen.findAllByText("AI call")).length).toBe(1);
    expect(screen.getAllByText("Criterion judgment recorded").length).toBe(1);
  });

  it("V-078: names stored-file deletion consistently and explains retained history", async () => {
    const row = { ...PAGE.items[0], event_type: "manuscript_purged", prompt_type: null };
    vi.stubGlobal("fetch", stubFetchByPath({
      "/audit": { ...PAGE, items: [row], total: 1 },
      "/audit/42": { ...row, input_hash: null, payload: { manuscript_id: 9 } },
    }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    expect((await screen.findAllByText("Stored file deleted")).length).toBe(1);
    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    expect(await screen.findByText(/An instructor deleted the uploaded file and its extracted text/))
      .toHaveTextContent("Saved reports, decisions, comparison evidence and history are kept.");
    expect(screen.getByText(/cannot be used as a source in future originality checks/)).toBeInTheDocument();
    expect(screen.getByText("manuscript_purged", { selector: "code" })).toBeInTheDocument();
    expect(screen.getByText(/"manuscript_id": 9/)).toBeInTheDocument();
  });

  it("V-081: explains record order without rewriting contrary historical times", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE, "/audit/42": DETAIL }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    expect(await screen.findByText(/Order: Highest entry number first/)).toHaveTextContent(
      "Stored times are shown unchanged and may not follow this order.",
    );
    const table = await screen.findByRole("table");
    const rows = await within(table).findAllByRole("row");
    expect(rows[1]).toHaveTextContent("Entry #42");
    expect(rows[2]).toHaveTextContent("Entry #41");
    fireEvent.click(within(rows[1]).getByRole("button", { name: /^View details for entry #/ }));
    expect(await screen.findByText(DETAIL.created_at)).toBeInTheDocument();
    expect(screen.getByText("Stored time")).toBeInTheDocument();
    expect(screen.getByText(/Entry numbers identify records, not verified event times/)).toBeInTheDocument();
  });

  it.each([
    ["2026-07-25T14:05:00Z", "2026-07-25T14:18:00Z"],
    ["2026-07-25T14:18:00Z", "2026-07-25T14:05:00Z"],
    ["2026-07-25T14:05:00Z", "2026-07-25T14:05:00Z"],
  ])("V-081: grouped records retain API order without inferring a duration (%s, %s)", async (firstTime, secondTime) => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": {
      ...PAGE, items: [
        { ...PAGE.items[0], id: 42, created_at: firstTime },
        { ...PAGE.items[0], id: 38, created_at: secondTime },
      ],
    } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    expect(await screen.findByText("Grouped entries")).toBeInTheDocument();
    expect(screen.queryByText(/events between/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Show all \d+ / }));
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows[2]).toHaveTextContent("Entry #42");
    expect(rows[3]).toHaveTextContent("Entry #38");
    expect(within(table).getAllByRole("button", { name: /^View details for entry #/ })).toHaveLength(2);
    expect(within(table).getByRole("button", { name: /^Hide \d+ / })).toHaveAttribute("aria-expanded", "true");
  });

  it("BUG (found live): the event-type key for an overridden flag never matched the real backend value, so it always showed a raw string instead of a label", async () => {
    const overridden = {
      items: [{ ...PAGE.items[0], id: 43, event_type: "flag_overridden" }],
      total: 1,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": overridden }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    expect((await screen.findAllByText("Finding dismissed")).length).toBe(1);
    expect(screen.queryAllByText("flag_overridden")).toHaveLength(0);
  });

  it("marks an instructor-initiated event distinctly from an automated one (icon meaning carried in text too, never color/shape alone)", async () => {
    const mixed = {
      items: [
        { ...PAGE.items[0], id: 44, event_type: "llm_call" },
        { ...PAGE.items[0], id: 45, event_type: "escalation_resolved" },
      ],
      total: 2,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": mixed }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(screen.getAllByText("Automated:", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Instructor action:", { exact: false }).length).toBeGreaterThan(0);
  });

  it("BUG-188: does not invent a vote count from an agreement field with unknown provenance", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(screen.queryByText(/grading passes agreed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0\.67/)).not.toBeInTheDocument();
    expect(screen.queryByText("semantic_grading")).not.toBeInTheDocument();
    expect(screen.getAllByText(/Semantic criterion review/).length).toBeGreaterThan(0);
  });

  it("shows an empty state honestly, not a blank table, and announces it", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({ "/audit": { items: [], total: 0, page: 1, page_size: 25 } }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    expect((await screen.findAllByText("No system activity or user actions have been recorded yet.")).length).toBeGreaterThanOrEqual(1);
    expect(await screen.findByText("No system activity or user actions have been recorded yet.", { selector: '[role="status"]' })).toBeInTheDocument();
  });

  it("BUG-188: opens with an instructor explanation and keeps exact data in a closed technical disclosure", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({ "/audit": PAGE, "/audit/42": DETAIL }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    expect(await screen.findByText(`History entry #42`)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "What this records" })).toBeInTheDocument();
    expect(screen.getByText(/completed an automated review step/)).toBeInTheDocument();
    const technical = screen.getByText("Technical record for reproducibility").closest("details");
    expect(technical).not.toHaveAttribute("open");
    expect(await screen.findByText(/agreement_score:\s*0\.667/)).toBeInTheDocument();
    expect(await screen.findByText(/input_hash:\s*abc123/)).toBeInTheDocument();
    expect(screen.getByText(/"prompt_type": "semantic_grading"/)).toBeInTheDocument();
    expect(screen.queryByText(/uv run python -m scripts\.replay_call/)).not.toBeInTheDocument();
    expect(screen.queryByText(/can reproduce the record/i)).not.toBeInTheDocument();
    expect(screen.getByText(/use it in a reproduction workflow/i)).toBeInTheDocument();
  });

  it("BUG-188: keeps override confidence exact in technical data without calling it grader agreement", async () => {
    const override = {
      ...PAGE.items[0],
      id: 43,
      event_type: "flag_overridden",
      prompt_type: null,
      prompt_version: null,
      agreement_score: 0.91,
    };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/audit": { items: [override], total: 1, page: 1, page_size: 25 },
        "/audit/43": {
          ...override,
          input_hash: null,
          payload: { flag_id: 19, confidence: 0.91, instructor_id: 1 },
        },
      }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("Finding dismissed");
    expect(screen.queryByText(/grading passes|0\.91/)).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    expect(await screen.findByText(/agreement_score:\s*0\.91/)).toBeInTheDocument();
    expect(screen.queryByText(/grading passes/)).not.toBeInTheDocument();
  });

  it("BUG-022: shows the manuscript's filename in the detail drawer, but not in the list rows (which stay light at volume)", async () => {
    const detailWithFilename = { ...DETAIL, manuscript_original_filename: "Chapter1-3_FinalDefense.pdf" };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({ "/audit": PAGE, "/audit/42": detailWithFilename }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(screen.queryByText("Chapter1-3_FinalDefense.pdf")).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    expect(await screen.findByText("Chapter1-3_FinalDefense.pdf")).toBeInTheDocument();
  });

  it("pre-filters by check_run_id when arriving from the report's audit-trail link", async () => {
    const fetchMock = stubFetchByPath({ "/audit": PAGE });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<AuditLogPage />, { route: "/audit?check_run_id=7", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(screen.getByText("check run 7")).toBeInTheDocument();
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain("check_run_id=7");
  });

  it("marks the active filter with aria-pressed, not color alone (WCAG 4.1.2)", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "AI calls" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "AI calls" }));
    expect(screen.getByRole("button", { name: "AI calls" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "false");
  });

  it("retains the existing criterion-judgment filter URL and exact event query after relabelling", async () => {
    const fetchMock = stubFetchByPath({ "/audit": PAGE });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<AuditLogPage />, { route: "/audit?check_run_id=7&filter=Escalations", path: "/audit" });
    await screen.findAllByText("Criterion judgment recorded");
    expect(screen.getByRole("button", { name: "Older history: criterion judgments" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "false");
    expect(new URL(String(fetchMock.mock.calls[0][0]), "http://localhost").searchParams.get("event_type")).toBe("escalation_resolved");
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(screen.getByRole("button", { name: "Older history: criterion judgments" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Older history: criterion judgments" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByRole("button", { name: "Escalations" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Older history: assessed criteria" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(call => new URL(String(call[0]), "http://localhost").searchParams.get("event_type") === "judgment_recorded")).toBe(true));
    expect(screen.getByRole("button", { name: "Older history: assessed criteria" })).toHaveAttribute("aria-pressed", "true");
  });

  it("BUG-463: the revision filter queries exact revisions, resets page and closes the previous detail", async () => {
    const fetchMock = stubFetchByPath({ "/audit": { ...PAGE, page: 2, total: 60 }, "/audit/42": DETAIL });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<AuditLogPage />, { route: "/audit?check_run_id=7&filter=Escalations&page=2&detail=42", path: "/audit" });
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Older history: judgment revisions" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Older history: judgment revisions" })).toHaveAttribute("aria-pressed", "true");
    const request = fetchMock.mock.calls.map(call => new URL(String(call[0]), "http://localhost"))
      .find(url => url.searchParams.get("event_type") === "judgment_revised");
    expect(request?.searchParams.get("check_run_id")).toBe("7");
    expect(request?.searchParams.get("page")).toBe("1");
    expect(request?.searchParams.has("event_type_prefix")).toBe(false);
  });

  it("BUG-463: keeps known automated entries from different runs separate despite matching group labels", async () => {
    const items = [7, 8].map(check_run_id => ({ ...PAGE.items[0], id: check_run_id, check_run_id }));
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    await screen.findByRole("table");
    expect(screen.getAllByRole("button", { name: /^View details for entry #/ })).toHaveLength(2);
    expect(screen.queryByText("Grouped entries")).not.toBeInTheDocument();
  });

  it.each(["toString", "constructor", "__proto__", "llm_future_event"])("BUG-463: qualifies unfamiliar %s instead of inferring origin or inherited labels", async event_type => {
    const row = { ...PAGE.items[0], event_type, prompt_type: "toString" };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": { ...PAGE, items: [row], total: 1 }, "/audit/42": { ...row, payload: { instructor_id: 1 } } }));
    renderWithProviders(<AuditLogPage />, { route: "/audit?detail=42" });
    expect(await screen.findByText("Not established by this entry.")).toBeVisible();
    expect(screen.queryByText(/Origin unavailable/)).not.toBeInTheDocument();
    expect(screen.queryByText("You")).not.toBeInTheDocument();
    expect(screen.queryByText("Automated:")).not.toBeInTheDocument();
  });

  it("focuses and titles the page on arrival (route focus management, previously missing entirely)", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(document.title).toBe("History - VERIDICAL");
  });

  it("the single desktop audit table resolves its accessible heading", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    const heading = document.getElementById("audit-log-heading");
    expect(heading).not.toBeNull();
    expect(heading?.textContent).toBe("History");
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getByRole("table")).toHaveAttribute("aria-labelledby", "audit-log-heading");
  });

  it("BUG (UX review finding): the Detail modal shows a real error and retry, never stays stuck on 'Loading' forever", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/audit": PAGE,
        "/audit/42": new Response(
          JSON.stringify({ error: { code: "not_found", message: "No history entry 42." } }),
          { status: 404 },
        ),
      }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    expect(await screen.findByRole("alert")).toHaveTextContent("No history entry 42.");
    expect(screen.queryByText("Loading history entry.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry history entry" })).toBeInTheDocument();
  });

  it("BUG (UX review finding): Previous/Next disabling itself no longer strands focus on <body> — it lands on the page indicator", async () => {
    const PAGE_MULTI = { ...PAGE, page_size: 1, total: 2 };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE_MULTI }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 2 of 2");
    expect(document.activeElement?.textContent).toBe("Page 2 of 2");
  });

  it("labels rubric-parse and model-exhausted events instead of showing the raw event_type string (same bug class as the flag_overridden fix)", async () => {
    const rare = {
      items: [
        { ...PAGE.items[0], id: 50, event_type: "rubric_parse_attempt" },
        { ...PAGE.items[0], id: 51, event_type: "llm_model_exhausted" },
      ],
      total: 2,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": rare }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    expect((await screen.findAllByText("Rubric parse attempt")).length).toBe(1);
    expect(screen.getAllByText("Model limit reached").length).toBe(1);
    expect(screen.queryAllByText("rubric_parse_attempt")).toHaveLength(0);
    expect(screen.queryAllByText("llm_model_exhausted")).toHaveLength(0);
  });

  it("BUG-188: labels current workflow events and humanizes future identifiers instead of exposing raw enums", async () => {
    const workflowEvents = {
      items: [
        { ...PAGE.items[0], id: 60, event_type: "citation_source_confirmed" },
        { ...PAGE.items[0], id: 61, event_type: "check_run_cancel_requested" },
        { ...PAGE.items[0], id: 62, event_type: "check_run_cancelled" },
        { ...PAGE.items[0], id: 63, event_type: "manuscript_ingestion_failure_dismissed" },
        { ...PAGE.items[0], id: 64, event_type: "future_review_event" },
      ],
      total: 5,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": workflowEvents }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });

    expect((await screen.findAllByText("Citation source confirmed")).length).toBe(1);
    expect(screen.getAllByText("Check cancellation requested").length).toBe(1);
    expect(screen.getAllByText("Check cancelled").length).toBe(1);
    expect(screen.getAllByText("Failed upload removed from Review Desk").length).toBe(1);
    expect(screen.getAllByText("Future review event").length).toBe(1);
    expect(screen.queryByText(/citation_source_confirmed|future_review_event/)).not.toBeInTheDocument();
  });

  it("still collapses consecutive automated rows that share one execution mode into one group (V-056 grouping, unchanged by BUG-219)", async () => {
    const sameMode = {
      items: [
        { ...PAGE.items[0], id: 70, llm_execution_mode: "fake" as const },
        { ...PAGE.items[0], id: 71, llm_execution_mode: "fake" as const },
        { ...PAGE.items[0], id: 72, llm_execution_mode: "fake" as const },
      ],
      total: 3,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": sameMode }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    // Only the desktop toggle is literally named "Show all" -- the mobile
    // one is an aria-hidden +/- glyph inside a button whose accessible
    // name is the group's own summary text, not this fixed string.
    expect((await screen.findAllByRole("button", { name: /^Show all \d+ / })).length).toBe(1);
    expect(screen.queryAllByRole("button", { name: /^View details for entry #/ })).toHaveLength(0);

    // Shared expand state -- toggling the desktop control expands both.
    fireEvent.click(screen.getByRole("button", { name: /^Show all \d+ / }));
    expect(await screen.findAllByRole("button", { name: /^View details for entry #/ })).toHaveLength(3);
  });

  it("BUG-219: never collapses a fake-mode row and a real-mode row into one group, even when adjacent with the same event_type and manuscript", async () => {
    const mixedMode = {
      items: [
        { ...PAGE.items[0], id: 80, llm_execution_mode: "fake" as const },
        { ...PAGE.items[0], id: 81, llm_execution_mode: "real" as const },
      ],
      total: 2,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": mixedMode }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    // Two ungrouped single rows, each with its own Detail button -- never
    // one "2 x ..." summary that would have to pick just one mode to state.
    expect((await screen.findAllByRole("button", { name: /^View details for entry #/ })).length).toBe(2);
    expect(screen.queryByRole("button", { name: /^Show all \d+ / })).not.toBeInTheDocument();
  });

  it("BUG-219: tags a fake-mode row 'Test mode' and an unknown-mode row 'Mode unknown', but a real-mode row gets no tag at all", async () => {
    const threeModes = {
      items: [
        { ...PAGE.items[0], id: 90, llm_execution_mode: "fake" as const },
        { ...PAGE.items[0], id: 91, llm_execution_mode: "unknown" as const },
        { ...PAGE.items[0], id: 92, llm_execution_mode: "real" as const },
      ],
      total: 3,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": threeModes }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    expect((await screen.findAllByText("Test mode")).length).toBe(1);
    expect(screen.getAllByText("Mode unknown").length).toBe(1);
    // "AI call" itself renders 3x2 = 6 times (once per row per view) --
    // asserting there are only 4 mode tags total is what proves the third
    // (real-mode) row got none, without needing a query that can express
    // "absent on exactly one of three rows."
    expect(screen.queryAllByText("Test mode").length + screen.queryAllByText("Mode unknown").length).toBe(2);
  });

  it("BUG-219: a non-LLM event never carries a mode tag, even defensively (the frontend's own gate, not just trust in the backend's)", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("Criterion judgment recorded");
    expect(screen.queryByText("Test mode")).not.toBeInTheDocument();
    expect(screen.queryByText("Mode unknown")).not.toBeInTheDocument();
  });

  it("BUG-219: the Detail explanation names test-mode/real/unknown honestly instead of always claiming 'completed an AI-assisted review step' with no qualifier", async () => {
    const fakeRow = { ...PAGE.items[0], id: 95, llm_execution_mode: "fake" as const };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/audit": { items: [fakeRow], total: 1, page: 1, page_size: 25 },
        "/audit/95": { ...fakeRow, input_hash: null, payload: { prompt_type: "semantic_grading", response: {} } },
      }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    fireEvent.click((await screen.findAllByRole("button", { name: /^View details for entry #/ }))[0]);
    expect(await screen.findByText(/using simulated fixture responses/)).toBeInTheDocument();
    expect(screen.getByText(/Do not treat the simulated result as a real AI assessment/)).toBeInTheDocument();
    expect(screen.queryByText(/preserved the exact inputs and response for reproducibility/)).not.toBeInTheDocument();
  });

  it("BUG-219 (backend review P1): a fixture or unknown-mode row's label and explanation never contain the literal phrases 'AI call' or 'AI-assisted' -- a real-mode row still does, per the ticket's own regression-test text", async () => {
    const threeModes = {
      items: [
        { ...PAGE.items[0], id: 97, llm_execution_mode: "fake" as const },
        { ...PAGE.items[0], id: 98, llm_execution_mode: "unknown" as const },
        { ...PAGE.items[0], id: 99, llm_execution_mode: "real" as const },
      ],
      total: 3,
      page: 1,
      page_size: 25,
    };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/audit": threeModes,
        "/audit/97": { ...threeModes.items[0], input_hash: null, payload: {} },
        "/audit/98": { ...threeModes.items[1], input_hash: null, payload: {} },
        "/audit/99": { ...threeModes.items[2], input_hash: null, payload: {} },
      }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("Test mode");

    // List: the bold label itself, not just the adjacent tag.
    expect(screen.getAllByText("Test-mode call").length).toBe(1);
    expect(screen.getAllByText("Automated review step").length).toBe(1);
    expect(screen.getAllByText("AI call").length).toBe(1); // the real-mode row only

    const detailButtons = screen.getAllByRole("button", { name: /^View details for entry #/ });
    for (const [index, mode] of [
      [0, "fake"],
      [1, "unknown"],
      [2, "real"],
    ] as const) {
      fireEvent.click(detailButtons[index]);
      const explanation = await screen.findByRole("heading", { name: "What this records" });
      const text = explanation.parentElement?.textContent ?? "";
      expect(text.includes("AI call")).toBe(false); // never, in any mode
      // Only a confirmed real-model record affirmatively claims "AI-assisted" --
      // the ticket's own wording for what that phrase must be reserved for.
      expect(text.includes("AI-assisted")).toBe(mode === "real");
      fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    }
  });

  it("BUG-219: an unknown-mode row's Detail explanation says the mode was never recorded, not that it was real or fake", async () => {
    const unknownRow = { ...PAGE.items[0], id: 96, llm_execution_mode: "unknown" as const };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/audit": { items: [unknownRow], total: 1, page: 1, page_size: 25 },
        "/audit/96": { ...unknownRow, input_hash: null, payload: { prompt_type: "semantic_grading", response: {} } },
      }),
    );
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    fireEvent.click((await screen.findAllByRole("button", { name: /^View details for entry #/ }))[0]);
    expect(
      await screen.findByText(/This entry records a completed automated review step. It does not establish whether the responses came from a real external model or simulated fixtures/),
    ).toBeInTheDocument();
  });

  it("BUG-219: names VERIDICAL, not an unscoped absolute, as the actor disallowing edits/deletes, on both the page intro and the Detail modal", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE, "/audit/42": DETAIL }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });
    await screen.findAllByText("AI call");
    expect(
      screen.getByText("Trace system activity and the actions of instructors and the panel. VERIDICAL does not allow a history entry to be edited or deleted."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Audit entries cannot be edited or deleted\.?$/)).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: /^View details for entry #/ })[0]);
    expect(await screen.findByText(/VERIDICAL does not allow this entry to be edited or deleted/)).toBeInTheDocument();
    expect(screen.getByText(/A database trigger rejects UPDATE and DELETE while enabled/)).toBeInTheDocument();
    expect(screen.getByText(/Privileged database access can bypass or disable this safeguard/)).toBeInTheDocument();
    expect(screen.queryByText(/^This entry is immutable/)).not.toBeInTheDocument();
  });

  it("BUG-304: states plainly when no history entries exist under All instead of blaming a filter", async () => {
    const emptyPage = { items: [], total: 0, page: 1, page_size: 25 };
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": emptyPage }));
    renderWithProviders(<AuditLogPage />, { route: "/audit", path: "/audit" });

    expect(
      (await screen.findAllByText("No system activity or user actions have been recorded yet.")).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("No history entries match this filter.")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "AI calls" }));
    expect((await screen.findAllByText("No history entries match this filter.")).length).toBeGreaterThanOrEqual(1);
  });
});

describe("History sections", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the activity log under the History heading with links to both pages", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/audit": PAGE }));
    renderWithProviders(<AuditLogPage />, { route: "/audit" });
    expect(await screen.findByRole("heading", { level: 1, name: "History" })).toBeInTheDocument();
    const sections = screen.getByRole("navigation", { name: "History sections" });
    expect(within(sections).getByRole("link", { name: "Activity log" })).toHaveAttribute("aria-current", "page");
    const stored = within(sections).getByRole("link", { name: "Stored files" });
    expect(stored).toHaveAttribute("href", "/stored-files");
    expect(stored).not.toHaveAttribute("aria-current");
    expect(within(sections).queryByRole("tab")).toBeNull();
  });
});
