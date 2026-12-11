import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/renderWithProviders";
import { apiError, routeFetch, type RecordedRequest } from "../test/routeFetch";
import { PanelPage } from "./PanelPage";

const GROUP = (chairId: number | null, extra: Record<string, unknown> = {}) => ({
  group_id: 4, group_name: "Group Alpha", chair_id: chairId,
  panelists: [
    { panelist_id: 1, display_name: "Dr. Reyes", deactivated_at: null, is_chair: chairId === 1 },
    { panelist_id: 2, display_name: "Prof. Cruz", deactivated_at: null, is_chair: chairId === 2 },
    { panelist_id: 3, display_name: "Dr. Gone", deactivated_at: "2026-11-20T00:00:00Z", is_chair: chairId === 3 },
  ],
  latest_check: null,
  ...extra,
});

function overview(chairId: number | null) {
  return { items: [GROUP(chairId)], total: 1, page: 1, page_size: 200 };
}

afterEach(() => vi.unstubAllGlobals());

/** Each panelist's chair choice, invite and Remove sit behind their Manage button. */
async function manage(name: string) {
  const button = await screen.findByRole("button", { name: `Manage ${name}` });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
}

describe("naming a group's chair on the Panel page", () => {
  it("shows one chair per group as a radio choice and marks the chair on the group card", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": overview(1),
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [],
    }).fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    await manage("Dr. Reyes"); await manage("Prof. Cruz"); await manage("Dr. Gone");
    const group = await screen.findByRole("radiogroup", { name: "Chair of Group Alpha" });
    expect(within(group).getByRole("radio", { name: "Chair: Dr. Reyes" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Chair: Prof. Cruz" })).not.toBeChecked();
    // A switched-off account cannot be named.
    expect(within(group).getByRole("radio", { name: "Chair: Dr. Gone" })).toBeDisabled();
    expect(screen.getByText("Chair: Dr. Reyes")).toBeVisible();
  });

  it("asks before replacing the chair, names both people, and sends the one change", async () => {
    let chair: number | null = 1;
    const { fetcher, requests } = routeFetch({
      "/panel-overview": () => overview(chair),
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [],
      "PUT /groups/4/panel/chair": (request: RecordedRequest) => { chair = (request.body as { panelist_id: number | null }).panelist_id; return { group_id: 4, panelists: [] }; },
    });
    vi.stubGlobal("fetch", fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    await manage("Prof. Cruz");
    fireEvent.click(await screen.findByRole("radio", { name: "Chair: Prof. Cruz" }));
    const dialog = await screen.findByRole("dialog", { name: "Name Prof. Cruz chair of Group Alpha?" });
    expect(dialog).toHaveTextContent("Dr. Reyes will no longer be the chair");
    // Nothing is sent until it is confirmed.
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Name chair" }));
    await waitFor(() => expect(requests.find((request) => request.method === "PUT")?.body).toEqual({ panelist_id: 2 }));
    expect(await screen.findByText("Prof. Cruz is now the chair of Group Alpha.")).toBeVisible();
  });

  it("clears the chair only after confirming, and keeps the old chair when it is cancelled", async () => {
    const { fetcher, requests } = routeFetch({
      "/panel-overview": overview(2),
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [],
    });
    vi.stubGlobal("fetch", fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    fireEvent.click(await screen.findByRole("radio", { name: "No chair" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave Group Alpha without a chair?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep as it is" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
    await manage("Prof. Cruz");
    expect(screen.getByRole("radio", { name: "Chair: Prof. Cruz" })).toBeChecked();
  });

  it("shows the server's refusal in the dialog and sends nothing else", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": overview(null),
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [],
      "PUT /groups/4/panel/chair": apiError(409, "conflict", "The group's chair changed while you were saving. Reload the panel and try again."),
    }).fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    await manage("Dr. Reyes");
    fireEvent.click(await screen.findByRole("radio", { name: "Chair: Dr. Reyes" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Name chair" }));
    expect(await within(dialog).findByText(/chair changed while you were saving/)).toBeVisible();
  });

  it("keeps a panelist's row to the name, the chair mark and the sheet state", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": overview(1),
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [],
    }).fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    const row = (await screen.findByRole("button", { name: "Manage Dr. Reyes" })).closest("li")!;
    expect(within(row).getByText("Chair")).toBeVisible();
    expect(within(row).queryByRole("radio")).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
  });

  it("says Result recorded and locks the chair and Remove once the chair has recorded", async () => {
    const recorded = { items: [GROUP(1, { latest_check: { check_run_id: 9, finished_at: null, sheets: [{ panelist_id: 1, state: "submitted" }],
      result: { decision: "approved", note: null, recorded_by_name: "Dr. Reyes", recorded_by_role: "panel_chair", recorded_at: null, missing_sheets: [] } } })], total: 1, page: 1, page_size: 200 };
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": recorded, "/panelists": { items: [], total: 0, page: 1, page_size: 200 }, "/check-runs": [],
    }).fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    expect(await screen.findByText("Result recorded")).toBeVisible();
    await manage("Prof. Cruz");
    expect(screen.getByRole("radio", { name: "Chair: Prof. Cruz" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Remove Prof. Cruz/ })).toBeDisabled();
    expect(screen.getAllByText(/result is recorded for the latest check/).length).toBeGreaterThan(0);
  });

  it("opens the group named in the address", async () => {
    const other = { ...GROUP(null), group_id: 5, group_name: "Group Beta", panelists: [] };
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": { items: [GROUP(1), other], total: 2, page: 1, page_size: 200 },
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 }, "/check-runs": [],
    }).fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel?group=5" });
    expect(await screen.findByRole("heading", { name: "Group Beta", level: 2 })).toBeVisible();
  });
});
