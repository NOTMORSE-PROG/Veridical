import { describe, expect, it } from "vitest";
import type { ComparisonPanelistOut, ComparisonSectionOut, SheetState } from "../api/types";
import { passBars } from "./comparisonView";
import { groupSheetCounts, orderGroups, passPosition, ratingOutOf100, rowChip, sheetCountParts, sheetProgressParts } from "./panelVisuals";
import type { RowState, SheetProgress } from "./sheetLogic";

function progress(patch: Partial<SheetProgress>): SheetProgress {
  return {
    total: 0, scored: 0, presentationEmpty: 0, otherEmpty: 0, unconfirmed: 0, needReason: 0, acceptable: 0, unsureOpen: 0,
    allPresentation: false, ...patch,
  } as SheetProgress;
}

describe("group sheet counts", () => {
  const panelists = [1, 2, 3, 4].map((id) => ({ panelist_id: id, display_name: `P${id}`, deactivated_at: null }));

  it("counts each panelist once: submitted, started (a reopened sheet too) or not started", () => {
    const sheets: { panelist_id: number; state: SheetState }[] = [
      { panelist_id: 1, state: "submitted" }, { panelist_id: 2, state: "draft" }, { panelist_id: 3, state: "reopened" },
    ];
    const counts = groupSheetCounts({ panelists, latest_check: { check_run_id: 5, finished_at: null, sheets } });
    expect(counts).toEqual({ submitted: 1, started: 2, notStarted: 1 });
    expect(sheetCountParts(counts).map((part) => `${part.value} ${part.label}`)).toEqual(["1 submitted", "2 started", "1 not started"]);
  });

  it("reads a group with no finished check as nothing started", () => {
    expect(groupSheetCounts({ panelists, latest_check: null })).toEqual({ submitted: 0, started: 0, notStarted: 4 });
  });

  it("leaves out the sheet of someone no longer on the group's panel", () => {
    const counts = groupSheetCounts({ panelists: panelists.slice(0, 1), latest_check: { check_run_id: 5, finished_at: null, sheets: [{ panelist_id: 9, state: "submitted" }] } });
    expect(counts).toEqual({ submitted: 0, started: 0, notStarted: 1 });
  });
});

describe("score sheet progress parts", () => {
  it("splits every row into confirmed, to confirm and empty", () => {
    const parts = sheetProgressParts(progress({ total: 10, scored: 4, unconfirmed: 2, needReason: 1, presentationEmpty: 2, otherEmpty: 1 }));
    expect(parts.map((part) => [part.label, part.value])).toEqual([["confirmed", 4], ["to confirm", 3], ["empty", 3]]);
    expect(parts.reduce((sum, part) => sum + part.value, 0)).toBe(10);
  });

  it("never draws a negative part", () => {
    expect(sheetProgressParts(progress({ total: 2, scored: 2, otherEmpty: 1 })).map((part) => part.value)).toEqual([2, 0, 1]);
  });
});

describe("score sheet row chip", () => {
  it("marks a row confirmed only when the panelist chose or kept its level", () => {
    const word = (state: RowState) => rowChip(state).word;
    expect((["kept", "changed", "used", "scored"] as RowState[]).map(word)).toEqual(["Confirmed", "Confirmed", "Confirmed", "Confirmed"]);
    // A pre-filled suggestion is not the panelist's until they keep it.
    expect(word("suggested")).toBe("To confirm");
    expect(word("changing")).toBe("Needs a reason");
    expect(word("empty")).toBe("Not scored");
  });
});

describe("rating on the scale of 100", () => {
  it("places points on the scale and stays inside it", () => {
    expect(ratingOutOf100(6, 12)).toBe(50);
    expect(ratingOutOf100(14, 12)).toBe(100);
    expect(ratingOutOf100(3, 0)).toBe(0);
  });
});

describe("comparison pass mark bars", () => {
  const column = (id: number, name: string, state: SheetState, sheet: number | null, onPanel = true): ComparisonPanelistOut =>
    ({ panelist_id: id, display_name: name, on_panel: onPanel, sheet_id: sheet, state, revision: 1, submitted_at: null });
  const section = (patch: Partial<ComparisonSectionOut> = {}): ComparisonSectionOut => ({
    rubric_id: 1, title: "Capstone", position: 0, pass_mark: 75, max_points: 12, criteria: [],
    totals: [
      { panelist_id: 1, sheet_id: 11, state: "submitted", total_points: 10, max_points: 12, complete: true, meets_pass_mark: true },
      { panelist_id: 2, sheet_id: 12, state: "submitted", total_points: 6, max_points: 12, complete: true, meets_pass_mark: false },
      { panelist_id: 3, sheet_id: 13, state: "draft", total_points: 4, max_points: 12, complete: false, meets_pass_mark: null },
    ] as ComparisonSectionOut["totals"],
    panel_mean_total: 8, meets_pass_mark_by_panel_mean: null, ...patch,
  });
  const columns = [column(1, "Dr. Lorna Reyes", "submitted", 11), column(2, "Prof. Ana Cruz", "submitted", 12), column(3, "Dr. Ramon Villanueva", "draft", 13)];

  it("gives each submitted sheet its points and the server's own pass mark result", () => {
    const bars = passBars(section(), columns);
    expect(bars.map((bar) => bar.text)).toEqual([
      "10 of 12 points, pass mark met",
      "6 of 12 points, below the pass mark",
      "Not in yet",
      "8 of 12 points, waiting for every sheet",
    ]);
    expect(bars.map((bar) => bar.met)).toEqual([true, false, null, null]);
  });

  it("never shows a draft's points, and states the mean's result once every sheet is in", () => {
    const bars = passBars(section({ meets_pass_mark_by_panel_mean: false }), columns);
    expect(bars[2].points).toBeNull();
    expect(bars[3].text).toBe("8 of 12 points, below the pass mark");
    expect(passBars(section({ panel_mean_total: null }), [])[0].text).toBe("Waiting for a submitted sheet");
  });

  it("names a sheet of someone no longer on the panel as such", () => {
    expect(passBars(section(), [column(1, "Dr. Lorna Reyes", "submitted", 11, false)])[0].name).toBe("Dr. Lorna Reyes (no longer on the panel)");
  });

  it("writes no percent sign anywhere", () => {
    for (const bar of passBars(section(), columns)) expect(bar.text).not.toContain("%");
  });
});

describe("where a total sits against the pass mark", () => {
  it("says above, at or below, with a total exactly on the mark read as at", () => {
    expect(passPosition(9, 75, 12)).toBe("at");
    expect(passPosition(10, 75, 12)).toBe("above");
    expect(passPosition(7.5, 75, 12)).toBe("below");
    // 6.4 of 8 is 80 out of 100 exactly, whatever the floating point says.
    expect(passPosition(6.4, 80, 8)).toBe("at");
    expect(passPosition(3, 75, 0)).toBeNull();
  });
});

describe("group order on the Panel page", () => {
  const member = (id: number) => ({ panelist_id: id, display_name: `P${id}`, deactivated_at: null });
  it("puts sheets still out first, then groups with panelists, then older sheets only, keeping the server's order within each", () => {
    const empty = { group_id: 1, group_name: "A", panelists: [], latest_check: null };
    const allIn = { group_id: 2, group_name: "B", panelists: [member(1)], latest_check: { check_run_id: 9, finished_at: null, sheets: [{ panelist_id: 1, state: "submitted" as const }] } };
    const waiting = { group_id: 3, group_name: "C", panelists: [member(2)], latest_check: { check_run_id: 8, finished_at: null, sheets: [] } };
    const olderOnly = { group_id: 4, group_name: "D", panelists: [], latest_check: null };
    const empty2 = { group_id: 5, group_name: "E", panelists: [], latest_check: null };
    const ordered = orderGroups([empty, allIn, waiting, olderOnly, empty2], (group) => (group.group_id === 4 ? 2 : 0));
    expect(ordered.map((group) => group.group_id)).toEqual([3, 2, 4, 1, 5]);
  });

  it("always puts the No group bucket last, even with sheets still out", () => {
    const noGroup = { group_id: 7, group_name: "Ungrouped", panelists: [member(3)], latest_check: { check_run_id: 5, finished_at: null, sheets: [] } };
    const empty = { group_id: 1, group_name: "A", panelists: [], latest_check: null };
    expect(orderGroups([noGroup, empty], () => 0).map((group) => group.group_id)).toEqual([1, 7]);
  });
});
