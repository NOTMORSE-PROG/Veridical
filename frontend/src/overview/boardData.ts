// The Overview's progress board: where each group stands on the way to a
// recorded result. Worked out from GET /panel-overview (the groups, their
// panels, chairs and latest check) and GET /stats (panel_progress). Nothing
// is invented: a stage with no data behind it is simply not done.
import type { OverviewGroupOut } from "../api/types";
import { DECISION_LABEL } from "../domain/decisionTone";
import { isNoGroupName } from "../domain/manuscriptLabel";
import { panelNextStep, type PanelStep } from "../domain/panelStatus";

export type BoardStageId = "set_up" | "checked" | "with_panel" | "result";
export type BoardStageState = "done" | "current" | "waiting";

export interface BoardStage {
  id: BoardStageId;
  label: string;
  state: BoardStageState;
}

export const BOARD_COPY = {
  title: "Progress by group",
  stages: { set_up: "Set up", checked: "Checked", with_panel: "With panel", result: "Result recorded" } satisfies Record<BoardStageId, string>,
  noGroups: "No group has a manuscript yet.",
  noCheck: "Waiting for a check",
  totalsLabel: "Checked manuscripts by panel progress",
  withPanel: "With a panel",
  resultRecorded: "Result recorded",
  noPanelOrChair: "Needs a panel or chair",
  needsPanel: "Needs a panel",
  needsChair: "Needs a chair",
  more: (shown: number, total: number) => `Showing ${shown} of ${total} groups. Open Panel for the rest.`,
} as const;

export interface BoardRow {
  groupId: number;
  name: string;
  stages: BoardStage[];
  /** The one thing that is next for this group. */
  next: string;
  nextTo: string | undefined;
  done: boolean;
}

/** The group's chair when one is named and still active. */
function activeChair(group: OverviewGroupOut) {
  const chair = group.panelists.find((member) => member.is_chair) ?? group.panelists.find((member) => member.panelist_id === group.chair_id);
  return chair && !chair.deactivated_at ? chair : null;
}

export function boardRow(group: OverviewGroupOut): BoardRow {
  const check = group.latest_check;
  const active = group.panelists.filter((member) => !member.deactivated_at);
  const chair = activeChair(group);
  const recorded = Boolean(check?.result);
  const done: Record<BoardStageId, boolean> = {
    set_up: true,
    checked: check !== null,
    with_panel: active.length > 0 && chair !== null,
    result: recorded,
  };
  const order: BoardStageId[] = ["set_up", "checked", "with_panel", "result"];
  const current = order.find((id) => !done[id]);
  // Where the panel stage is not yet done it says what is missing, the same
  // words the totals under the rows use for the same groups.
  const missingPanel = active.length === 0 ? BOARD_COPY.needsPanel : BOARD_COPY.needsChair;
  const stages = order.map((id): BoardStage => ({
    id,
    label: id === "with_panel" && check !== null && !done.with_panel ? missingPanel : BOARD_COPY.stages[id],
    state: done[id] ? "done" : id === current ? "current" : "waiting",
  }));
  let step: PanelStep | null = null;
  if (check) {
    const submitted = check.sheets.filter((sheet) => sheet.state === "submitted" && active.some((member) => member.panelist_id === sheet.panelist_id)).length;
    const anyChair = group.panelists.find((member) => member.is_chair) ?? group.panelists.find((member) => member.panelist_id === group.chair_id);
    step = panelNextStep({
      assigned: active.length, submitted,
      chair: anyChair ? { display_name: anyChair.display_name, deactivated: Boolean(anyChair.deactivated_at) } : null,
      recorded, checkRunId: check.check_run_id,
    });
  }
  const resultLabel = check?.result ? DECISION_LABEL[check.result.decision] : undefined;
  return {
    groupId: group.group_id,
    name: group.group_name,
    stages,
    next: step ? (step.id === "result_recorded" && resultLabel ? resultLabel : step.label) : BOARD_COPY.noCheck,
    nextTo: step?.to === "/panel" ? `/panel?group=${group.group_id}` : step?.to,
    done: recorded,
  };
}

/** Groups to draw: the "No group" bucket holds manuscripts without a group,
 * so it is not a group to follow. Unfinished groups come first. */
export function boardRows(groups: readonly OverviewGroupOut[]): BoardRow[] {
  return groups
    .filter((group) => !isNoGroupName(group.group_name))
    .map(boardRow)
    .sort((a, b) => Number(a.done) - Number(b.done) || a.name.localeCompare(b.name));
}

export interface BoardTotals {
  total: number;
  parts: { id: "result_recorded" | "with_panel" | "no_panel_or_chair"; label: string; value: number; series: "a" | "b" | "c" }[];
}

/** The totals are counted from the rows drawn under them, so the bar and the
 * rows always agree. A group that has a check but no panel and chair yet is
 * "no panel or chair"; one still waiting for its check is left out. */
export function boardTotals(rows: readonly BoardRow[]): BoardTotals | null {
  const checked = rows.filter((row) => row.stages[1].state === "done");
  if (checked.length === 0) return null;
  const recorded = checked.filter((row) => row.done).length;
  const withPanel = checked.filter((row) => !row.done && row.stages[2].state === "done").length;
  const parts: BoardTotals["parts"] = [
    { id: "result_recorded", label: BOARD_COPY.resultRecorded, value: recorded, series: "a" },
    { id: "with_panel", label: BOARD_COPY.withPanel, value: withPanel, series: "b" },
    { id: "no_panel_or_chair", label: BOARD_COPY.noPanelOrChair, value: checked.length - recorded - withPanel, series: "c" },
  ];
  return { total: checked.length, parts };
}
