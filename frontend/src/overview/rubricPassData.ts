// Words and figures for the Overview's "Rubric pass marks" card and its
// weekly activity line, worked out from GET /stats/rubrics and GET /stats.
// A rubric's pass mark is stated met or not met only on points a person
// stands behind (D-038); points that are still suggestions are
// "waiting for the panel", never counted as met.
import type { RubricPassCounts, WeeklyFinishedChecks } from "../api/types";
import { OVERVIEW_RUBRIC_LIMIT } from "../config/ui";
import { outOf100 } from "../rubric/rubricFacts";
import { plural } from "./overviewData";

export const RUBRIC_PASS_COPY = {
  met: "Met",
  below: "Below the pass mark",
  notStated: "Waiting for the panel",
  noRubric: "No active rubric yet. Confirm a rubric to see its pass mark here.",
  noChecks: "No checked manuscript applied one of your active rubrics yet.",
  notStatedNote: "Waiting for the panel: no sheet is in yet. Met or below is stated only on the panel's points.",
  aboutCounts: "About these counts",
  openRubrics: "Open Rubrics",
  allRubrics: "All rubrics",
  activityTitle: "Checks finished per week",
} as const;

export interface RubricPassFigures {
  /** Rubrics with at least one checked manuscript, at most the display limit. */
  shown: RubricPassCounts[];
  /** More rubrics have checks than the card draws. */
  more: boolean;
  takeaway: string;
  notes: string[];
}

/** Checks still waiting for the panel's sheets. Older answers carry only `not_stated`. */
export function waitingForPanel(row: RubricPassCounts): number {
  return row.waiting_for_panel ?? row.not_stated;
}

export function rubricPassLabel(row: RubricPassCounts): string {
  return `${row.title}, pass mark ${outOf100(row.pass_mark)}`;
}

export function rubricPassFigures(rows: readonly RubricPassCounts[]): RubricPassFigures {
  const checked = rows.filter((row) => row.checks > 0);
  // A rubric whose checks had no points scale has nothing to draw; it is
  // named in a note and in the table instead of an empty bar.
  const drawable = checked.filter((row) => row.checks > row.no_points_scale);
  const shown = drawable.slice(0, OVERVIEW_RUBRIC_LIMIT);
  const below = checked.filter((row) => row.not_met > 0).length;
  const scored = checked.filter((row) => row.checks > row.no_points_scale);
  const notes: string[] = [];
  if (checked.some((row) => waitingForPanel(row) > 0)) notes.push(RUBRIC_PASS_COPY.notStatedNote);
  for (const row of checked.filter((each) => each.no_points_scale > 0)) {
    notes.push(`${row.title}: ${row.no_points_scale} ${plural(row.no_points_scale, "check has", "checks have")} no points scale to compare.`);
  }
  const statedNone = scored.every((row) => row.met + row.not_met === 0);
  const takeaway = scored.length === 0
    ? "None of these rubrics has a points scale to compare with a pass mark."
    : statedNone
      ? "No result stated yet: the panel's sheets are still to come."
      : `${below} of ${scored.length} ${plural(scored.length, "rubric has", "rubrics have")} a manuscript below its pass mark.`;
  return { shown, more: drawable.length > shown.length, takeaway, notes };
}

export interface ActivityFigures {
  points: { label: string; value: number }[];
  summary: string;
  total: number;
}

const WEEK_LABEL = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/** "Week of 3 Nov". The date is a calendar day, so it is read as UTC to
 * keep the browser's own time zone from moving it a day. */
export function weekLabel(weekStart: string): string {
  const date = new Date(`${weekStart}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? weekStart : `Week of ${WEEK_LABEL.format(date)}`;
}

/** `scope` is the phrase for the page's Program filter ("in BSIT"), if any. */
export function activityFigures(weeks: readonly WeeklyFinishedChecks[], scope?: string): ActivityFigures {
  const points = weeks.map((week) => ({ label: weekLabel(week.week_start), value: Math.max(0, week.finished_checks) }));
  const total = points.reduce((sum, point) => sum + point.value, 0);
  const most = points.reduce((max, point) => Math.max(max, point.value), 0);
  const where = scope ? ` ${scope}` : "";
  const summary = total === 0
    ? `No checks finished${where} in the last ${points.length} weeks.`
    : `${total} ${plural(total, "check", "checks")} finished${where} in ${points.length} weeks. Most in a week: ${most}.`;
  return { points, summary, total };
}
