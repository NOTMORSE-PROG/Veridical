import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLocation } from "react-router";
import type { RubricListItem } from "../api/types";
import { renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { ManageRubricPage } from "./Manage";

// The Signal Studio has one responsive semantic timeline; CSS changes its
// layout without duplicating controls in the DOM.

const FAMILY_ID = "22222222-2222-2222-2222-222222222222";

const V2: RubricListItem = {
  id: 20,
  rubric_family_id: FAMILY_ID,
  version: 2,
  title: "V2.pdf",
  is_active: false,
  created_at: "2026-07-25T00:00:00Z",
  criteria_count: 5,
  report_count: 0,
  program: null,
  program_ids: [],
  programs: [],
};

const V1: RubricListItem = {
  id: 10,
  rubric_family_id: FAMILY_ID,
  version: 1,
  title: "V1.pdf",
  is_active: true,
  created_at: "2026-06-01T00:00:00Z",
  criteria_count: 4,
  report_count: 3,
  program: null,
  program_ids: [],
  programs: [],
};

function rubricDetail(item: RubricListItem, extra: Record<string, unknown> = {}) {
  return {
    id: item.id, rubric_family_id: item.rubric_family_id, version: item.version, title: item.title,
    parse_status: "parsed", parse_issues: null, is_active: item.is_active, is_latest_version: true, can_edit_criteria: true,
    revision: 3, program: item.program, kind: "general", pass_mark: null, effective_pass_mark: 80,
    criteria: [
      { id: 1, type: "semantic", text: "Discussion compares findings", evidence: null, weight: 1, position: 0, scope: "paper",
        levels: [{ level: 1, name: "Beginning", descriptor: "d", points: 1 }, { level: 2, name: "Exemplary", descriptor: "d", points: 4 }],
        student_outcomes: [{ id: 7, code: "SO1", title: "Apply knowledge", so_set_id: 3 }] },
      { id: 2, type: "not_assessable", text: "Clear delivery", evidence: null, weight: 1, position: 1, scope: "presentation", student_outcomes: [] },
    ],
    ...extra,
  };
}

function CurrentLocation() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname}{location.search}</output>;
}

describe("ManageRubricPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("binds a contextual version upload to the selected family and clears it before a new rubric", async () => {
    const second: RubricListItem = { ...V1, id: 99, rubric_family_id: "33333333-3333-3333-3333-333333333333" };
    const posts: URL[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (init?.method === "POST" && url.pathname === "/rubrics") {
        posts.push(url);
        expect(init.body).toBeInstanceOf(FormData);
        return new Response(JSON.stringify({ error: { code: "file_malformed", message: "Controlled unreadable rubric." } }), { status: 422 });
      }
      return stubFetchByPath({
        "/auth/me": { id: 1 },
        "/rubric-families": [V1, second],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
        [`/rubric-families/${second.rubric_family_id}/versions`]: [second],
      })(input, init);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />, { route: `/rubric?family=${second.rubric_family_id}`, uploadInstructorId: 1 });
    const versionButton = await screen.findByRole("button", { name: "Upload new version" });
    versionButton.focus();
    fireEvent.click(versionButton);
    expect(screen.getByRole("dialog", { name: "Upload new rubric version" })).toHaveTextContent(/New version of V1.pdf.*Rubric #99/);
    const file = new File(["source"], "required-format.docx");
    const send = async () => {
      const input = screen.getByLabelText("Choose file");
      await waitFor(() => expect(input).not.toBeDisabled());
      fireEvent.change(input, { target: { files: [file] } });
      fireEvent.click(screen.getByRole("button", { name: "Continue to review" }));
      await screen.findByText("Controlled unreadable rubric.");
    };
    await send();
    expect(posts).toHaveLength(1);
    expect(posts[0].searchParams.get("family_id")).toBe(second.rubric_family_id);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Upload new version" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Upload rubric" }));
    expect(screen.getByRole("dialog", { name: "Upload rubric" })).not.toHaveTextContent("New version of");
    await send();
    expect(posts).toHaveLength(2);
    expect(posts[1].searchParams.has("family_id")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("link", { name: /Rubric #10/ }));
    await waitFor(() => expect(screen.getByRole("link", { name: /Rubric #10/ })).toHaveAttribute("aria-current", "true"));
    fireEvent.click(screen.getByRole("button", { name: "Upload new version" }));
    expect(screen.getByRole("dialog", { name: "Upload new rubric version" })).toHaveTextContent(/New version of V1.pdf.*Rubric #10/);
    await send();
    expect(posts).toHaveLength(3);
    expect(posts[2].searchParams.get("family_id")).toBe(FAMILY_ID);
  });

  it("shows the active rubric and every version, newest first", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [V1],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V2, V1],
      }),
    );
    renderWithProviders(<ManageRubricPage />);

    // V2 only appears in the version list (the header shows the ACTIVE
    // one, V1) — waiting on it proves the versions query actually
    // resolved, not just the family-list fallback used for the header.
    expect(await screen.findByText("V2.pdf")).toBeInTheDocument();
    expect(screen.getByText("Version 1")).toBeInTheDocument();
    expect(screen.getAllByText("Active").length).toBeGreaterThan(0);
    const versionCells = within(screen.getByRole("region", { name: "Version history" })).getAllByText(/^v[12]$/);
    expect(versionCells.map((el) => el.textContent)).toEqual(["v2", "v1"]);
    expect(screen.getByText("3 pinned reports")).toBeInTheDocument();
  });

  it("shows an empty state when no rubric has been uploaded yet", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/rubric-families": [] }));
    renderWithProviders(<ManageRubricPage />);
    expect(await screen.findByText("No rubric yet")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Upload rubric" }),
    ).toBeInTheDocument();
  });

  it("honestly says a shown rubric is not active yet, instead of asserting a false 'Active' status (P1 found live)", async () => {
    const draftFamily: RubricListItem = { ...V1, is_active: false };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [draftFamily],
        [`/rubric-families/${FAMILY_ID}/versions`]: [draftFamily],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    expect(await screen.findByText("Latest draft")).toBeInTheDocument();
    expect(screen.getByText("No active version")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Review and activate" })).toBeInTheDocument();
  });

  it("labels the shown version from its open items, not from how it was prepared (BUG-566)", async () => {
    const detail = (details: unknown) => ({ id: V1.id, rubric_family_id: FAMILY_ID, version: 1, title: "V1.pdf", parse_status: "needs_review",
      parse_issues: ["Purpose levels may be shifted."], is_active: true, is_latest_version: false, criteria: [], parse_issue_details: details });
    const issue = (status: string) => ({ id: 1, criterion_id: 2, level: 3, code: "not_in_source", message: "m", status, resolution: null });
    vi.stubGlobal("fetch", stubFetchByPath({
      "/rubric-families": [V1],
      [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
      [`/rubrics/${V1.id}`]: detail([issue("open")]),
    }));
    const { unmount } = renderWithProviders(<ManageRubricPage />);
    expect(await screen.findByText("Active with items to check · correct it in a new version")).toBeInTheDocument();
    unmount();

    vi.stubGlobal("fetch", stubFetchByPath({
      "/rubric-families": [V1],
      [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
      [`/rubrics/${V1.id}`]: detail([issue("acknowledged")]),
    }));
    renderWithProviders(<ManageRubricPage />);
    expect(await screen.findByText("Flagged when prepared · all items checked")).toBeInTheDocument();
    expect(screen.queryByText(/needs review/i)).not.toBeInTheDocument();
  });

  it("lets an instructor switch when more than one rubric exists", async () => {
    const secondFamily: RubricListItem = {
      ...V1,
      id: 99,
      rubric_family_id: "33333333-3333-3333-3333-333333333333",
      is_active: false,
    };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [V1, secondFamily],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    const list = await screen.findByRole("region", { name: "Your rubrics" });
    expect(within(list).getAllByRole("link")).toHaveLength(2);
    expect(within(list).getByRole("button", { name: /^All/ })).toHaveTextContent("2");
  });

  it("keeps duplicate-title rubrics distinguishable and selects the URL's family", async () => {
    const second: RubricListItem = { ...V1, id: 99, rubric_family_id: "33333333-3333-3333-3333-333333333333" };
    vi.stubGlobal("fetch", stubFetchByPath({
      "/rubric-families": [V1, second],
      [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
      [`/rubric-families/${second.rubric_family_id}/versions`]: [second],
    }));
    renderWithProviders(<><ManageRubricPage /><CurrentLocation /></>, { route: `/rubric?family=${second.rubric_family_id}` });
    const chosen = await screen.findByRole("link", { name: /V1.pdf \(v1\).*4 criteria.*Rubric #99/ });
    expect(chosen).toHaveAttribute("aria-current", "true");
    const other = screen.getByRole("link", { name: /V1.pdf \(v1\).*4 criteria.*Rubric #10/ });
    expect(other).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "View criteria" })).toHaveAttribute("href", "/rubric/99/review");
    fireEvent.click(other);
    await waitFor(() => expect(screen.getByLabelText("Current location")).toHaveTextContent(`/rubric?family=${FAMILY_ID}`));
    expect(screen.getByRole("link", { name: "View criteria" })).toHaveAttribute("href", "/rubric/10/review");
  });

  it("Activate calls the activate endpoint for that version", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://localhost").pathname;
      if (path === `/rubrics/${V2.id}/activate`) {
        expect(init?.method).toBe("POST");
        return new Response(JSON.stringify({ ...V2, is_active: true }), { status: 200 });
      }
      if (path === "/rubric-families") return new Response(JSON.stringify([V1]), { status: 200 });
      if (path === `/rubric-families/${FAMILY_ID}/versions`) {
        return new Response(JSON.stringify([V2, V1]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);

    await screen.findByText("V2.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/rubrics/${V2.id}/activate`),
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(await screen.findByText("Version 2 is now active.")).toBeInTheDocument();
  });

  it("sends the instructor to review a version whose items are still open instead of activating it (BUG-566)", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === `/rubrics/${V2.id}/activate`) {
        return new Response(JSON.stringify({ error: { code: "unresolved_rubric_issues", message: "Open items", details: { open_issue_ids: ["a"] } } }), { status: 409 });
      }
      if (path === "/rubric-families") return new Response(JSON.stringify([V1]), { status: 200 });
      if (path === `/rubric-families/${FAMILY_ID}/versions`) return new Response(JSON.stringify([V2, V1]), { status: 200 });
      if (path === `/rubrics/${V1.id}`) return new Response(JSON.stringify(rubricDetail(V1)), { status: 200 });
      return new Response("{}", { status: 200 });
    }));
    renderWithProviders(<ManageRubricPage />);

    await screen.findByText("V2.pdf");
    await screen.findByRole("group", { name: "Kind" });
    fireEvent.click(screen.getByRole("button", { name: "Activate" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Version 2 has 1 item to check");
    await waitFor(() => expect(alert).toHaveFocus());
    expect(within(alert).getByRole("link", { name: "Review Version 2" })).toHaveAttribute("href", `/rubric/${V2.id}/review`);
    expect(screen.queryByText("Version 2 is now active.")).not.toBeInTheDocument();
  });

  it("does not offer Delete for the active version", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [V1],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V2, V1],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    await screen.findByText("V2.pdf");
    expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
  });

  it("Delete requires confirmation before the endpoint is called (a misclick no longer destroys a version)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://localhost").pathname;
      if (path === `/rubrics/${V2.id}` && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (path === "/rubric-families") return new Response(JSON.stringify([V1]), { status: 200 });
      if (path === `/rubric-families/${FAMILY_ID}/versions`) {
        return new Response(JSON.stringify([V2, V1]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);

    await screen.findByText("V2.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByText("Delete version 2?")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining(`/rubrics/${V2.id}`),
      expect.objectContaining({ method: "DELETE" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete version" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining(`/rubrics/${V2.id}`),
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
    expect(screen.queryByText("Delete version 2?")).not.toBeInTheDocument();
  });

  it("announces the in-flight delete, not just the visual button label (UX review finding)", async () => {
    let resolveDelete: (() => void) | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://localhost").pathname;
      if (path === `/rubrics/${V2.id}` && init?.method === "DELETE") {
        await new Promise<void>((resolve) => {
          resolveDelete = resolve;
        });
        return new Response(null, { status: 204 });
      }
      if (path === "/rubric-families") return new Response(JSON.stringify([V1]), { status: 200 });
      if (path === `/rubric-families/${FAMILY_ID}/versions`) {
        return new Response(JSON.stringify([V2, V1]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);

    await screen.findByText("V2.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByText("Delete version 2?");
    fireEvent.click(screen.getByRole("button", { name: "Delete version" }));

    const pending = await screen.findByText("Deleting version 2.");
    expect(pending).toHaveAttribute("role", "status");

    resolveDelete?.();
    await waitFor(() => expect(screen.queryByText("Delete version 2?")).not.toBeInTheDocument());
  });

  it("Cancel on the delete confirmation closes it without calling the endpoint", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/rubric-families") return new Response(JSON.stringify([V1]), { status: 200 });
      if (path === `/rubric-families/${FAMILY_ID}/versions`) {
        return new Response(JSON.stringify([V2, V1]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);

    await screen.findByText("V2.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete version 2?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Delete version 2?")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining(`/rubrics/${V2.id}`),
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("shows an always-visible reason (not a hover-only tooltip) when Delete is blocked by pinned reports", async () => {
    const pinnedDraft: RubricListItem = { ...V2, id: 21, version: 3, report_count: 2, title: "V3.pdf" };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [V1],
        [`/rubric-families/${FAMILY_ID}/versions`]: [pinnedDraft, V1],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    await screen.findByText("V3.pdf");
    expect(screen.getAllByText("Reports pinned").length).toBe(1);
  });

  it("offers every program as a choice, with Every program checked when the family has none", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [V1],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
        "/programs": [
          { id: 1, name: "CS" },
          { id: 2, name: "IT" },
        ],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    const group = await screen.findByRole("group", { name: "Programs" });
    expect(within(group).getByRole("checkbox", { name: "Every program" })).toBeChecked();
    expect(within(group).getByRole("checkbox", { name: "CS" })).not.toBeChecked();
    expect(within(group).getByRole("checkbox", { name: "IT" })).not.toBeChecked();
  });

  it("shows the programs already set as checked, and not Every program", async () => {
    const both: RubricListItem = { ...V1, program: "CS", program_ids: [1, 2], programs: ["CS", "IT"] };
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [both],
        [`/rubric-families/${FAMILY_ID}/versions`]: [both],
        "/programs": [
          { id: 1, name: "CS" },
          { id: 2, name: "IT" },
        ],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    const group = await screen.findByRole("group", { name: "Programs" });
    expect(within(group).getByRole("checkbox", { name: "CS" })).toBeChecked();
    expect(within(group).getByRole("checkbox", { name: "IT" })).toBeChecked();
    expect(within(group).getByRole("checkbox", { name: "Every program" })).not.toBeChecked();
  });

  function programFetch(family: RubricListItem) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
      if (path === "/rubric-families") return new Response(JSON.stringify([family]), { status: 200 });
      if (path === `/rubric-families/${FAMILY_ID}/versions`) {
        return new Response(JSON.stringify([family]), { status: 200 });
      }
      if (path === "/programs") {
        return new Response(JSON.stringify([{ id: 1, name: "CS" }, { id: 2, name: "IT" }]), { status: 200 });
      }
      if (path === `/rubric-families/${FAMILY_ID}/program` && init?.method === "PUT") {
        return new Response(JSON.stringify([family]), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
  }

  function putBody(fetchMock: ReturnType<typeof programFetch>) {
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT") as
      | [string, RequestInit]
      | undefined;
    return JSON.parse((call?.[1]?.body as string) ?? "{}");
  }

  it("choosing programs PUTs every chosen program id for the whole family", async () => {
    const fetchMock = programFetch(V1);
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);
    const group = await screen.findByRole("group", { name: "Programs" });
    fireEvent.click(within(group).getByRole("checkbox", { name: "CS" }));
    await waitFor(() => expect(putBody(fetchMock)).toEqual({ program_ids: [1] }));
  });

  it("choosing Every program PUTs an empty list", async () => {
    const both: RubricListItem = { ...V1, program: "CS", program_ids: [1, 2], programs: ["CS", "IT"] };
    const fetchMock = programFetch(both);
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);
    const group = await screen.findByRole("group", { name: "Programs" });
    fireEvent.click(within(group).getByRole("checkbox", { name: "Every program" }));
    await waitFor(() => expect(putBody(fetchMock)).toEqual({ program_ids: [] }));
  });

  it("shows the server's refusal when a program choice conflicts with outcome tags", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input.toString(), "http://localhost").pathname;
      if (path === "/rubric-families" || path === `/rubric-families/${FAMILY_ID}/versions`) {
        return new Response(JSON.stringify([V1]), { status: 200 });
      }
      if (path === "/programs") return new Response(JSON.stringify([{ id: 1, name: "CS" }]), { status: 200 });
      if (init?.method === "PUT") {
        return new Response(
          JSON.stringify({ error: { code: "outcome_program_conflict", message: "Some criteria are tagged with outcomes from a set for a different program.", details: {} } }),
          { status: 409 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<ManageRubricPage />);
    const group = await screen.findByRole("group", { name: "Programs" });
    fireEvent.click(within(group).getByRole("checkbox", { name: "CS" }));
    expect(await screen.findByText(/different program/)).toBeInTheDocument();
  });

  it("V-064: renders no program control when no programs are configured on the account", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/rubric-families": [V1],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
        "/programs": [],
      }),
    );
    renderWithProviders(<ManageRubricPage />);
    await screen.findAllByText("Active");
    expect(screen.queryByLabelText("Program")).not.toBeInTheDocument();
  });
});

describe("rubric kind and pass mark (V-108)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubDetail(extra: Record<string, unknown> = {}, onPut?: (body: unknown) => Response) {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (init?.method === "PUT" && url.pathname === `/rubrics/${V1.id}/criteria`) {
        return onPut ? onPut(JSON.parse(String(init.body))) : new Response(JSON.stringify(rubricDetail(V1, extra)), { status: 200 });
      }
      return stubFetchByPath({
        "/rubric-families": [V1, { ...V2, id: 30, rubric_family_id: "44444444-4444-4444-4444-444444444444", title: "SO Rubric", is_active: true }],
        [`/rubric-families/${FAMILY_ID}/versions`]: [V1],
        [`/rubrics/${V1.id}`]: rubricDetail(V1, extra),
        "/rubrics/30": rubricDetail({ ...V2, id: 30, title: "SO Rubric" }, { kind: "student_outcome", pass_mark: 70, effective_pass_mark: 70 }),
      })(input, init);
    });
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  }

  it("lists each rubric with its kind and pass mark, and filters by kind", async () => {
    stubDetail();
    renderWithProviders(<ManageRubricPage />, { route: `/rubric?family=${FAMILY_ID}` });
    const list = await screen.findByRole("region", { name: "Your rubrics" });
    // Each card carries the kind as a chip and the pass mark as one short fact.
    expect(await within(list).findByText("Pass mark 80")).toBeVisible();
    expect(await within(list).findByText("Pass mark 70")).toBeVisible();
    // The scale, the points reading, the split and the tags are in the opened rubric, not on the cards.
    expect(list.querySelector(".signal-vis-steps, .signal-vis-track, .signal-vis-split")).toBeNull();
    expect(within(list).queryByText(/tagged/)).toBeNull();
    expect(within(list).queryByText(/the default/)).toBeNull();
    const cards = within(list).getAllByRole("link").map((link) => link.closest("li") as HTMLElement);
    expect(cards.map((card) => within(card).getByText(/^(General|Student outcome)$/).textContent).sort()).toEqual(["General", "Student outcome"]);
    fireEvent.click(within(list).getByRole("button", { name: /^Student outcome/ }));
    expect(within(list).getAllByRole("link")).toHaveLength(1);
    expect(within(list).getByRole("link")).toHaveAccessibleName(/SO Rubric/);
  });

  it("saves the kind and pass mark through the criteria save, with every criterion unchanged", async () => {
    const bodies: unknown[] = [];
    stubDetail({}, (body) => { bodies.push(body); return new Response(JSON.stringify(rubricDetail(V1, { kind: "student_outcome", pass_mark: 75 })), { status: 200 }); });
    renderWithProviders(<ManageRubricPage />, { route: `/rubric?family=${FAMILY_ID}` });
    const kind = await screen.findByRole("group", { name: "Kind" });
    for (const split of screen.getAllByRole("group", { name: "2 criteria by scope" })) {
      expect(split).toHaveTextContent(/1 paper.*1 presentation/);
    }
    expect(screen.getByText("1 of 2 criteria tagged")).toBeVisible();
    expect(screen.getByText("Uses the default. Pass mark: 80 out of 100 (3.2 of 4 points).")).toBeVisible();
    const save = screen.getByRole("button", { name: "Save changes" });
    expect(save).toBeDisabled();
    const pass = screen.getByLabelText("Pass mark");
    fireEvent.change(pass, { target: { value: "150" } });
    fireEvent.click(save);
    expect(await screen.findByText("Enter a pass mark from 1 to 100, with at most two decimals.")).toBeVisible();
    expect(bodies).toHaveLength(0);
    fireEvent.change(pass, { target: { value: "75" } });
    // The rubric's own points sit right beside the "out of 100" input as it is typed.
    expect(screen.getByText("= 3 of 4 points on the paper criteria")).toBeVisible();
    fireEvent.click(within(kind).getByRole("radio", { name: "Student outcome" }));
    fireEvent.click(save);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ confirm: false, expected_revision: 3, kind: "student_outcome", pass_mark: 75 });
    const sent = (bodies[0] as { criteria: Record<string, unknown>[] }).criteria;
    expect(sent.map((row) => [row.id, row.scope, "so_outcome_ids" in row])).toEqual([[1, "paper", false], [2, "presentation", false]]);
    expect(await screen.findByText(/Saved. New checks use this kind and pass mark/)).toBeInTheDocument();
  });

  it("renames every version of the rubric from the library", async () => {
    const fetcher = stubDetail();
    const base = fetcher.getMockImplementation()!;
    const puts: unknown[] = [];
    fetcher.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (init?.method === "PUT" && url.pathname === `/rubric-families/${FAMILY_ID}/title`) {
        puts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify([{ ...V1, title: "BSIT Capstone Format" }]), { status: 200 });
      }
      return base(input, init);
    });
    renderWithProviders(<ManageRubricPage />, { route: `/rubric?family=${FAMILY_ID}` });
    fireEvent.click(await screen.findByRole("button", { name: "Rename V1.pdf" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename rubric" });
    const field = within(dialog).getByRole("textbox", { name: "Rubric name" });
    fireEvent.change(field, { target: { value: "  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save name" }));
    expect(within(dialog).getByText("Enter a name for the rubric.")).toBeVisible();
    fireEvent.change(field, { target: { value: "BSIT Capstone Format" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(puts).toEqual([{ title: "BSIT Capstone Format" }]));
    expect(await screen.findByText("Renamed to BSIT Capstone Format.")).toBeInTheDocument();
  });

  it("warns when the rubric has no levels with points", async () => {
    stubDetail({ criteria: [{ id: 1, type: "semantic", text: "A", evidence: null, weight: 1, position: 0, scope: "paper", levels: null, student_outcomes: [] }] });
    renderWithProviders(<ManageRubricPage />, { route: `/rubric?family=${FAMILY_ID}` });
    // A chip states it on the surface; the consequence is one click away.
    expect(await screen.findByText("No levels with points")).toBeVisible();
    expect(screen.getAllByRole("link", { name: "Add levels on the criteria screen" }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "What this means" }));
    expect(screen.getByText(/This rubric has no levels with points, so it will show no points or pass mark/)).toBeVisible();
  });

  it("shows the lock when a check already used the version, with no way to save", async () => {
    stubDetail({ can_edit_criteria: false });
    renderWithProviders(<ManageRubricPage />, { route: `/rubric?family=${FAMILY_ID}` });
    // The lock is a chip; its reason opens with a click instead of a paragraph.
    fireEvent.click(await screen.findByRole("button", { name: "Why this is locked" }));
    expect(screen.getByText(/A check already used this version, so its kind and pass mark are fixed/)).toBeVisible();
    expect(screen.getByText("Kind and pass mark are locked")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Pass mark")).toBeDisabled();
  });
});
