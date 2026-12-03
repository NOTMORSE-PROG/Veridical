// What the panel pictures draw (V-109): a group's sheets split by state, a
// score sheet's rows split by what the panelist still has to do, and a
// section's points on the scale of 100 beside its pass mark. Counts only;
// nothing here reads another panelist's levels.
import type { OverviewGroupOut, SheetState } from "../api/types";
import { isNoGroupName } from "../domain/manuscriptLabel";
import type { SetupIconName, SplitPart } from "../ui/SetupVisuals";
import type { StatusChipTone } from "../ui/StatusChip";
import { SHEET_STATE_WORD } from "./panelWords";
import type { RowState, SheetProgress } from "./sheetLogic";

export interface SheetCounts {
  submitted: number;
  started: number;
  notStarted: number;
}

/** The latest check's sheets of the people on the group's panel now. A
 * reopened sheet counts as started: it is open again and not submitted. */
export function groupSheetCounts(group: Pick<OverviewGroupOut, "panelists" | "latest_check">): SheetCounts {
  const states = new Map(group.latest_check?.sheets.map((sheet) => [sheet.panelist_id, sheet.state]) ?? []);
  const counts: SheetCounts = { submitted: 0, started: 0, notStarted: 0 };
  for (const member of group.panelists) {
    const state = states.get(member.panelist_id) ?? "not_started";
    if (state === "submitted") counts.submitted += 1;
    else if (state === "not_started") counts.notStarted += 1;
    else counts.started += 1;
  }
  return counts;
}

export function sheetCountParts(counts: SheetCounts): SplitPart[] {
  return [
    { label: SHEET_STATE_WORD.submitted.toLowerCase(), value: counts.submitted, series: "a" },
    { label: SHEET_STATE_WORD.draft.toLowerCase(), value: counts.started, series: "b" },
    { label: SHEET_STATE_WORD.not_started.toLowerCase(), value: counts.notStarted, series: "c" },
  ];
}

export const SHEET_STATE_LOOK: Record<SheetState, { icon: SetupIconName; tone: StatusChipTone }> = {
  not_started: { icon: "clock", tone: "neutral" },
  draft: { icon: "pencil", tone: "info" },
  submitted: { icon: "check", tone: "success" },
  reopened: { icon: "refresh", tone: "warning" },
};

/** A score sheet's rows as three parts: confirmed by the panelist, holding a
 * level that still waits for them (a suggestion, or a change without its
 * reason), and empty. The three always add up to every row. */
export function sheetProgressParts(progress: SheetProgress): SplitPart[] {
  const empty = progress.presentationEmpty + progress.otherEmpty;
  return [
    { label: "confirmed", value: progress.scored, series: "a" },
    { label: "to confirm", value: Math.max(0, progress.total - progress.scored - empty), series: "b" },
    { label: "empty", value: empty, series: "c" },
  ];
}

/** The chip a score sheet row carries in its heading. Confirmed is the
 * panelist's own act; a suggestion is never shown as confirmed. */
export function rowChip(state: RowState): { icon: SetupIconName; tone: StatusChipTone; word: string } {
  switch (state) {
    case "kept":
    case "changed":
    case "used":
    case "scored":
      return { icon: "check", tone: "success", word: "Confirmed" };
    case "suggested":
      return { icon: "eye", tone: "info", word: "To confirm" };
    case "changing":
      return { icon: "pencil", tone: "warning", word: "Needs a reason" };
    case "empty":
      return { icon: "clock", tone: "neutral", word: "Not scored" };
  }
}

/** Points as a rating on the scale of 100, for drawing beside the pass mark.
 * Zero when the section has no points to earn. */
export function ratingOutOf100(points: number, maxPoints: number): number {
  if (!(maxPoints > 0) || !Number.isFinite(points)) return 0;
  return Math.min(100, Math.max(0, (points / maxPoints) * 100));
}

export type PassPosition = "above" | "at" | "below";

/** Where a points total sits against a pass mark that is out of 100 of the
 * section's points. Compared as points x 100 against pass mark x maximum so
 * no rounding moves a total that sits exactly on the mark. Null when the
 * section has no points to earn. */
export function passPosition(points: number, passMark: number, maxPoints: number): PassPosition | null {
  if (!(maxPoints > 0) || !Number.isFinite(points)) return null;
  const difference = points * 100 - passMark * maxPoints;
  if (Math.abs(difference) < 1e-9) return "at";
  return difference > 0 ? "above" : "below";
}

export const PASS_POSITION_LOOK: Record<PassPosition, { icon: SetupIconName; word: string }> = {
  above: { icon: "arrow-up", word: "above the pass mark" },
  at: { icon: "check", word: "at the pass mark" },
  below: { icon: "arrow-down", word: "below the pass mark" },
};

/** Groups in the order the instructor works them: sheets still out on the
 * latest check first, then groups with panelists, then groups that only
 * have sheets on older checks, then the rest. The "No group" bucket always
 * comes last, whatever it holds, because it is not a group a panel scores.
 * The order within each kind is the server's. */
export function orderGroups<T extends Pick<OverviewGroupOut, "group_id" | "group_name" | "panelists" | "latest_check">>(
  groups: readonly T[], olderChecksWithSheets: (group: T) => number,
): T[] {
  const rank = (group: T) => {
    if (isNoGroupName(group.group_name)) return 4;
    const counts = groupSheetCounts(group);
    if (group.latest_check && counts.started + counts.notStarted > 0) return 0;
    if (group.panelists.length > 0) return 1;
    if (olderChecksWithSheets(group) > 0) return 2;
    return 3;
  };
  return groups.map((group, index) => ({ group, index, rank: rank(group) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.group);
}
