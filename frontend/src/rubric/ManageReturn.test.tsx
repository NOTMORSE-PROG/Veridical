import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RubricListItem } from "../api/types";
import { ManageRubricPage } from "./Manage";

const OLD: RubricListItem = { id: 10, rubric_family_id: "11111111-1111-1111-1111-111111111111", version: 1, title: "Older rubric.pdf",
  is_active: true, created_at: "2026-06-01T00:00:00Z", criteria_count: 4, report_count: 3, program: null, program_ids: [], programs: [] };
const NEW: RubricListItem = { id: 30, rubric_family_id: "33333333-3333-3333-3333-333333333333", version: 1, title: "Just confirmed.docx",
  is_active: true, created_at: "2026-11-28T00:00:00Z", criteria_count: 4, report_count: 0, program: null, program_ids: [], programs: [] };

function detail(item: RubricListItem) {
  return { id: item.id, rubric_family_id: item.rubric_family_id, version: 1, title: item.title, parse_status: "parsed", parse_issues: null,
    is_active: true, is_latest_version: true, can_edit_criteria: true, revision: 1, program: null, kind: "general", pass_mark: null,
    effective_pass_mark: 80, criteria: [] };
}

describe("Rubrics list opened from a rubric", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the rubric named in the link selected while the cached list is read again", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (path === "/rubric-families") return json([OLD, NEW]);
      if (path === `/rubric-families/${NEW.rubric_family_id}/versions`) return json([NEW]);
      if (path === `/rubric-families/${OLD.rubric_family_id}/versions`) return json([OLD]);
      if (path === "/rubrics/30") return json(detail(NEW));
      if (path === "/rubrics/10") return json(detail(OLD));
      return new Response(JSON.stringify({ error: { code: "internal", message: "no handler" } }), { status: 404 });
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The list cached before the new rubric was confirmed.
    queryClient.setQueryData(["rubric-families"], [OLD]);
    await queryClient.invalidateQueries({ queryKey: ["rubric-families"], refetchType: "none" });
    const router = createMemoryRouter([{ path: "/rubric", element: <ManageRubricPage /> }],
      { initialEntries: [`/rubric?family=${NEW.rubric_family_id}`] });
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
    await waitFor(() => expect(screen.getAllByText("Just confirmed.docx").length).toBeGreaterThan(0));
    await waitFor(() => expect(router.state.location.search).toBe(`?family=${NEW.rubric_family_id}`));
  });
});
