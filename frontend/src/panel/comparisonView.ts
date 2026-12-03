// How the instructor's panel comparison reads the server's numbers (V-109,
// spec 4.15). The means, spreads and the disagreement flag are the server's
// (backend V-103); this only puts them into words and lines them up by
// panelist. Points only: no percentage is computed here.
import type {
  ComparisonCriterionOut, ComparisonEntryOut, ComparisonPanelistOut, ComparisonSectionOut, ComparisonTotalOut, PanelComparisonOut,
} from "../api/types";
import { passMarkText } from "../rubric/rubricFacts";
import { points } from "./panelWords";

/** A panelist's column: their sheet's entry for one criterion, when it counts. */
export function entryFor(criterion: ComparisonCriterionOut, panelist: ComparisonPanelistOut): ComparisonEntryOut | null {
  if (panelist.sheet_id === null) return null;
  return criterion.entries.find((entry) => entry.sheet_id === panelist.sheet_id) ?? null;
}

export function totalFor(section: ComparisonSectionOut, panelist: ComparisonPanelistOut): ComparisonTotalOut | null {
  if (panelist.sheet_id === null) return null;
  return section.totals.find((total) => total.sheet_id === panelist.sheet_id) ?? null;
}

/** Only a submitted sheet is read: a draft is "Not in yet" in every cell. */
export function isIn(panelist: ComparisonPanelistOut): boolean {
  return panelist.state === "submitted";
}

/** A level the system proposed but was not sure about: shown in the AI
 * suggestion column marked as such, and never a "change" for a panelist to
 * explain, since it was never pre-filled on their sheet. */
export function isUnsureProposal(criterion: ComparisonCriterionOut): boolean {
  return criterion.ai_proposal?.confidence === "unsure";
}

export function isChanged(criterion: ComparisonCriterionOut, entry: ComparisonEntryOut | null): boolean {
  return Boolean(entry?.level_name && criterion.ai_proposal && !isUnsureProposal(criterion) && entry.level_name !== criterion.ai_proposal.level_name);
}

/** The instructor's own column: the level they recorded on the report. */
export const INSTRUCTOR_COLUMN = "Your level (instructor)";
export const INSTRUCTOR_NOT_RECORDED = "Not recorded yet";

export const UNSURE_PROPOSAL_NOTE = "system not sure";
export const UNSURE_COLUMN_NOTE = "Not sure: the system left this criterion for a person. Its level is shown for reference and was not pre-filled on the score sheets.";
/** The same note in one line, for the table's own surface. */
export const UNSURE_COLUMN_SHORT = "Not sure: shown for reference, never pre-filled on a score sheet";

/** The AI suggestion cell: the level and points, marked when the system was
 * not sure about it. `points` joins like the cell it sits in. */
export function proposalText(criterion: ComparisonCriterionOut, join: (level: string, pts: string) => string): string {
  if (!criterion.ai_proposal) return "None";
  const text = join(criterion.ai_proposal.level_name, points(criterion.ai_proposal.points));
  return isUnsureProposal(criterion) ? `${text} (${UNSURE_PROPOSAL_NOTE})` : text;
}

/** The agreement column in words. */
export function agreementWords(criterion: ComparisonCriterionOut): string {
  if (criterion.n_submitted === 0) return "No sheet in yet";
  if (criterion.n_submitted === 1 || criterion.spread === null) return "One sheet so far";
  if (criterion.spread === 0) return "Same level";
  return criterion.spread === 1 ? "1 point apart" : `${points(criterion.spread)} points apart`;
}

export type AgreementKind = "waiting" | "same" | "within" | "disagree";

export interface AgreementLook {
  kind: AgreementKind;
  // The chip's word.
  word: string;
  // The reason, said on the row: how far apart and the limit it is held to.
  detail: string | null;
}

/** The points a criterion's spread may reach before it counts as a
 * disagreement: the configured share of the criterion's top points. The
 * server makes the call; this only names the limit it used. */
export function disagreementLimit(criterion: ComparisonCriterionOut, fraction: number): number {
  return Math.round(fraction * criterion.max_points * 100) / 100;
}

/** The agreement on one criterion as a chip word and its reason. Whether it
 * is a disagreement is the server's flag; the row says why, so two rows one
 * point apart read differently only when their limits differ, and say so. */
export function agreementLook(criterion: ComparisonCriterionOut, fraction: number): AgreementLook {
  if (criterion.n_submitted === 0) return { kind: "waiting", word: "No sheet in yet", detail: null };
  if (criterion.n_submitted === 1 || criterion.spread === null) return { kind: "waiting", word: "One sheet so far", detail: null };
  if (criterion.spread === 0) return { kind: "same", word: "Same level", detail: null };
  const apart = agreementWords(criterion);
  const limit = disagreementLimit(criterion, fraction);
  const limitText = `${points(limit)} ${limit === 1 ? "point" : "points"}`;
  return criterion.disagreement
    ? { kind: "disagree", word: "Disagree", detail: `${apart}, more than the ${limitText} allowed on a ${points(criterion.max_points)}-point criterion` }
    : { kind: "within", word: "Within limit", detail: `${apart}, within the ${limitText} allowed on a ${points(criterion.max_points)}-point criterion` };
}

/** The agreement as one line of text, for the exported table. */
export function agreementText(criterion: ComparisonCriterionOut, fraction: number): string {
  const look = agreementLook(criterion, fraction);
  return look.detail ? `${look.word}: ${look.detail}` : look.word;
}

/** Comments on the manuscript counted by their author's account. */
export function commentCounts(comments: readonly { author: { id: number | null } }[]): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  for (const comment of comments) {
    if (comment.author.id !== null) counts.set(comment.author.id, (counts.get(comment.author.id) ?? 0) + 1);
  }
  return counts;
}

/** The levels the dot strip draws: every level someone on the panel chose or
 * the AI suggested, lowest points first. */
export function dotStripLevels(criterion: ComparisonCriterionOut, panelists: readonly ComparisonPanelistOut[]): string[] {
  const seen = new Map<string, number>();
  for (const panelist of panelists) {
    if (!isIn(panelist) || !panelist.on_panel) continue;
    const entry = entryFor(criterion, panelist);
    if (entry?.level_name && entry.points !== null) seen.set(entry.level_name, entry.points);
  }
  if (criterion.ai_proposal) seen.set(criterion.ai_proposal.level_name, criterion.ai_proposal.points);
  return [...seen.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name);
}

export interface PassBar {
  key: string;
  name: string;
  // Null while the sheet is not submitted, or the mean waits for sheets.
  points: number | null;
  maxPoints: number;
  // The server's own comparison with the pass mark; null while not known.
  met: boolean | null;
  // "6 of 12 points, below the pass mark": the bar in words.
  text: string;
}

function passBarText(pointsValue: number | null, maxPoints: number, met: boolean | null, waiting: string): string {
  if (pointsValue === null) return waiting;
  const result = met === null ? "" : met ? ", pass mark met" : ", below the pass mark";
  return `${points(pointsValue)} of ${points(maxPoints)} points${result}`;
}

/** One bar per panelist column and one for the panel mean, each a section's
 * points against its pass mark. Whether a total meets the pass mark is the
 * server's answer, never worked out again here. */
export function passBars(section: ComparisonSectionOut, panelists: readonly ComparisonPanelistOut[]): PassBar[] {
  const bars: PassBar[] = panelists.map((panelist, index) => {
    const total = isIn(panelist) ? totalFor(section, panelist) : null;
    const met = total?.meets_pass_mark ?? null;
    return {
      key: `column-${index}`,
      name: panelist.on_panel ? panelist.display_name : `${panelist.display_name} (no longer on the panel)`,
      points: total ? total.total_points : null,
      maxPoints: total?.max_points ?? section.max_points,
      met,
      text: passBarText(total ? total.total_points : null, total?.max_points ?? section.max_points, met, "Not in yet"),
    };
  });
  bars.push({
    key: "mean",
    name: "Panel mean",
    points: section.panel_mean_total,
    maxPoints: section.max_points,
    met: section.meets_pass_mark_by_panel_mean,
    // The mean is met or below only once every sheet is in.
    text: `${passBarText(section.panel_mean_total, section.max_points, section.meets_pass_mark_by_panel_mean, "Waiting for a submitted sheet")}${
      section.panel_mean_total !== null && section.meets_pass_mark_by_panel_mean === null ? ", waiting for every sheet" : ""}`,
  });
  return bars;
}

export function submittedCount(comparison: PanelComparisonOut): { submitted: number; onPanel: number } {
  const onPanel = comparison.panelists.filter((panelist) => panelist.on_panel);
  return { submitted: onPanel.filter(isIn).length, onPanel: onPanel.length };
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The comparison of one rubric as a CSV table, the way the screen shows it. */
export function comparisonCsv(section: ComparisonSectionOut, panelists: readonly ComparisonPanelistOut[], fraction: number): string {
  const head = ["Criterion", "Scope", "AI suggestion", INSTRUCTOR_COLUMN, ...panelists.map((panelist) => panelist.display_name), "Mean points", "Agreement"];
  const rows = section.criteria.map((criterion) => [
    criterion.text,
    criterion.scope === "presentation" ? "Presentation" : "Paper",
    proposalText(criterion, (level, pts) => `${level} (${pts})`),
    criterion.instructor_level ? `${criterion.instructor_level.level_name} (${points(criterion.instructor_level.points)})` : INSTRUCTOR_NOT_RECORDED,
    ...panelists.map((panelist) => {
      if (!isIn(panelist)) return "Not in yet";
      const entry = entryFor(criterion, panelist);
      return entry?.level_name ? `${entry.level_name} (${points(entry.points ?? 0)})${entry.override_reason ? `: ${entry.override_reason}` : ""}` : "Not scored";
    }),
    criterion.mean_points === null ? "" : points(criterion.mean_points),
    agreementText(criterion, fraction),
  ]);
  const totals = ["Points", "", "", "", ...panelists.map((panelist) => {
    const total = totalFor(section, panelist);
    return isIn(panelist) && total ? `${points(total.total_points)} of ${points(total.max_points)}` : "Not in yet";
  }), section.panel_mean_total === null ? "" : `${points(section.panel_mean_total)} of ${points(section.max_points)}`, ""];
  const pass = [passMarkText(section.pass_mark, section.max_points), "", "", "", ...panelists.map((panelist) => {
    const met = totalFor(section, panelist)?.meets_pass_mark;
    return !isIn(panelist) || met === null || met === undefined ? "" : met ? "Met" : "Below";
  }), section.meets_pass_mark_by_panel_mean === null ? "Waiting" : section.meets_pass_mark_by_panel_mean ? "Met" : "Below", ""];
  return [head, ...rows, totals, pass].map((row) => row.map(csvCell).join(",")).join("\r\n");
}
