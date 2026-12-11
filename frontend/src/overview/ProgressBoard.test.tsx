import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OverviewGroupOut } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { routeFetch } from "../test/routeFetch";
import { boardRow, boardRows, boardTotals } from "./boardData";
import { ProgressBoardCard } from "./ProgressBoard";
import { waitingForPanel } from "./rubricPassData";

const member = (id: number, extra: Record<string, unknown> = {}) => ({ panelist_id: id, display_name: `P${id}`, deactivated_at: null, ...extra });
const RESULT = { decision: "approved", note: null, recorded_by_name: "P1", recorded_by_role: "panel_chair", recorded_at: "2026-12-01T08:00:00Z", missing_sheets: [] };

function group(patch: Partial<OverviewGroupOut> & { group_id: number; group_name: string }): OverviewGroupOut {
  return { panelists: [], latest_check: null, chair_id: null, ...patch } as OverviewGroupOut;
}

describe("progress board stages", () => {
  it("is only set up while the group has no finished check", () => {
    const row = boardRow(group({ group_id: 1, group_name: "Alpha" }));
    expect(row.stages.map((stage) => `${stage.id}:${stage.state}`)).toEqual(["set_up:done", "checked:current", "with_panel:waiting", "result:waiting"]);
    expect(row.next).toBe("Waiting for a check");
  });

  it("asks for a panel, then a chair, then the sheets", () => {
    const check = { check_run_id: 9, finished_at: null, sheets: [{ panelist_id: 1, state: "submitted" as const }] };
    expect(boardRow(group({ group_id: 1, group_name: "A", latest_check: check })).next).toBe("Assign a panel");
    const noChair = boardRow(group({ group_id: 1, group_name: "A", latest_check: check, panelists: [member(1), member(2)] }));
    expect(noChair.next).toBe("Name a chair");
    expect(noChair.stages[2].state).toBe("current");
    const waiting = boardRow(group({ group_id: 1, group_name: "A", latest_check: check, chair_id: 1, panelists: [member(1, { is_chair: true }), member(2)] }));
    expect(waiting.next).toBe("Waiting for 1 sheet");
    expect(waiting.stages.map((stage) => stage.state)).toEqual(["done", "done", "done", "current"]);
  });

  it("counts a switched-off chair as no chair", () => {
    const check = { check_run_id: 9, finished_at: null, sheets: [] };
    const row = boardRow(group({ group_id: 1, group_name: "A", latest_check: check, chair_id: 1, panelists: [member(1, { is_chair: true, deactivated_at: "2026-11-01T00:00:00Z" }), member(2)] }));
    expect(row.stages[2].state).toBe("current");
    expect(row.next).toBe("Name a chair");
  });

  it("finishes every stage once a result is recorded, and leaves the ungrouped bucket out", () => {
    const done = group({ group_id: 1, group_name: "Alpha", chair_id: 1, panelists: [member(1, { is_chair: true })],
      latest_check: { check_run_id: 9, finished_at: null, sheets: [{ panelist_id: 1, state: "submitted" }], result: RESULT as never } });
    const rows = boardRows([done, group({ group_id: 2, group_name: "Ungrouped" }), group({ group_id: 3, group_name: "Beta" })]);
    expect(rows.map((row) => row.name)).toEqual(["Beta", "Alpha"]);
    expect(rows[1].stages.every((stage) => stage.state === "done")).toBe(true);
    expect(rows[1].next).toBe("Approved for defense");
  });

  it("totals the three panel_progress counts and says nothing without them", () => {
    expect(boardTotals([])).toBeNull();
    const chair = { panelist_id: 1, display_name: "P1", deactivated_at: null, is_chair: true };
    const checked = { check_run_id: 9, finished_at: null, sheets: [] };
    const totals = boardTotals(boardRows([
      group({ group_id: 1, group_name: "A", latest_check: { ...checked, result: RESULT as never }, chair_id: 1, panelists: [chair] }),
      group({ group_id: 2, group_name: "B", latest_check: checked, chair_id: 1, panelists: [chair] }),
      group({ group_id: 3, group_name: "C", latest_check: checked }),
      group({ group_id: 4, group_name: "D" }),
    ]));
    // Counted from the groups drawn: one recorded, one with its panel, one without; the unchecked one is not counted.
    expect(totals?.total).toBe(3);
    expect(totals?.parts.map((part) => part.value)).toEqual([1, 1, 1]);
  });
});

describe("rubric pass bar third count", () => {
  it("reads waiting_for_panel, and falls back to not_stated for an older answer", () => {
    const row = { rubric_family_id: "a", title: "T", kind: "format", pass_mark: 0.6, checks: 5, met: 1, not_met: 1, not_stated: 3, no_points_scale: 0 } as never;
    expect(waitingForPanel(row)).toBe(3);
    expect(waitingForPanel({ ...(row as object), waiting_for_panel: 2 } as never)).toBe(2);
  });
});

describe("ProgressBoardCard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("draws one calm row per group with its stages and next step", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": { total: 2, page: 1, page_size: 200, items: [
        group({ group_id: 1, group_name: "Alpha", chair_id: 1, panelists: [member(1, { is_chair: true })],
          latest_check: { check_run_id: 9, finished_at: null, sheets: [{ panelist_id: 1, state: "submitted" }], result: RESULT as never } }),
        group({ group_id: 2, group_name: "Beta" }),
      ] },
      "/stats": { panel_progress: { with_panel: 1, result_recorded: 1, no_panel_or_chair: 0 } },
    }).fetcher);
    renderWithProviders(<ProgressBoardCard />, { route: "/overview", authInstructorId: 1 });
    const board = (await screen.findByRole("heading", { name: "Progress by group" })).closest("section")!;
    expect(await within(board).findByText("1 of 2 groups have a recorded result.")).toBeVisible();
    const beta = within(board).getByRole("link", { name: "Beta" }).closest("li")!;
    expect(within(beta).getByLabelText("Checked: next")).toBeInTheDocument();
    expect(within(beta).getByText("Waiting for a check")).toBeVisible();
    const alpha = within(board).getByRole("link", { name: "Alpha" }).closest("li")!;
    expect(within(alpha).getAllByRole("listitem").every((item) => item.getAttribute("data-state") === "done")).toBe(true);
    expect(within(alpha).getByText("Approved for defense")).toBeVisible();
    expect(board).not.toHaveTextContent("%");
  });
});
