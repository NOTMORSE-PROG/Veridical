// V-108: the numbers behind the report's and the review's small visuals
// (points bars, the criteria progress bar, level steps, finding counts).
// Kept apart from the components so each mapping can be checked on its own.
// Nothing here turns readiness into a number: a rubric's own points are a
// printed scale (D-038), counts are counts, and every visual also gets the
// sentence returned beside it.
import type { CriterionLevel, FlagSummaryOut, PanelSummaryOut, ReportOut, ResultRowCommon, RubricLevel, RubricSection } from "../api/types";
import { isOptionalComparisonLead } from "../domain/comparisonLeadIdentity";
import { isUncountedRecencyNote } from "../domain/findingSummary";
import { isLegacyUndecided } from "../domain/undecidedPairs";
import { formatPoints, passMarkText } from "../rubric/rubricFacts";
import { clusterFlagFindings } from "./flagClusters";
import { SHEET_STATE_WORD } from "../panel/panelWords";

/** A share of a bar as an SVG attribute. Geometry only: never shown as text. */
function share(value: number, whole: number): string {
  if (!(whole > 0) || !Number.isFinite(value)) return "0%";
  const percent = Math.min(100, Math.max(0, (value / whole) * 100));
  return `${Number(percent.toFixed(3))}%`;
}

export type PointsBasis = "recorded" | "suggested";

export interface PointsBarModel {
  /** How far the fill runs along the track. */
  fill: string;
  /** Where the pass-mark tick sits, or null when there is no pass mark to draw. */
  tick: string | null;
  /** Suggested points are drawn in the quiet tint, recorded points solid. */
  basis: PointsBasis;
}

/** Achieved against possible points, with the pass mark (out of 100) as a tick. */
export function pointsBar(achieved: number, possible: number, passMark: number | null, basis: PointsBasis): PointsBarModel {
  const tick = passMark !== null && Number.isFinite(passMark) && passMark > 0 && passMark <= 100 && possible > 0
    ? share(passMark, 100) : null;
  return { fill: share(achieved, possible), tick, basis };
}

/** "19 of 36 points", or "Suggested 19 of 36 points" while nobody confirmed them. */
export function pointsText(achieved: number, possible: number, basis: PointsBasis): string {
  return `${basis === "suggested" ? "Suggested " : ""}${formatPoints(achieved)} of ${formatPoints(possible)} points`;
}

export interface RubricPointsModel {
  bar: PointsBarModel;
  points: string;
  passMark: string;
  /** One sentence that says everything the bar draws. */
  spoken: string;
}

/** Null for a rubric with no points scale: there is nothing to draw. */
export function rubricPoints(section: Pick<RubricSection, "title" | "achieved_points" | "max_points" | "pass_mark" | "rating_basis">): RubricPointsModel | null {
  if (section.achieved_points === null || section.max_points === null || !(section.max_points > 0)) return null;
  const basis: PointsBasis = section.rating_basis === "automatic" ? "suggested" : "recorded";
  const points = pointsText(section.achieved_points, section.max_points, basis);
  const passMark = passMarkText(section.pass_mark, section.max_points);
  return {
    bar: pointsBar(section.achieved_points, section.max_points, section.pass_mark, basis),
    points,
    passMark,
    spoken: `${section.title}: ${points}. ${passMark}.`,
  };
}

export type CriteriaSegmentId = "confirmed" | "proposed" | "ungraded";

export interface CriteriaProgressModel {
  total: number;
  segments: { id: CriteriaSegmentId; label: string; value: number }[];
  /** Criteria that still need the instructor; some of them carry a proposed grade. */
  waiting: number;
  spoken: string;
}

const GRADED: ReadonlySet<ResultRowCommon["outcome"]> = new Set(["passed", "failed"]);

/**
 * Every criterion in exactly one part: a grade a person stands behind, a
 * grade the system proposed that nobody confirmed, or no grade at all. The
 * confirmed and proposed counts are the report's own; an older report that
 * does not carry them falls back to graded and not graded.
 */
export function criteriaProgress(report: Pick<ReportOut, "results" | "pending_review_count" | "n_criteria_confirmed" | "n_criteria_proposed">): CriteriaProgressModel {
  const total = report.results.length;
  const waiting = Math.max(0, report.pending_review_count);
  let confirmed: number;
  let proposed: number;
  if (report.n_criteria_confirmed !== undefined) {
    confirmed = Math.min(total, Math.max(0, report.n_criteria_confirmed));
    proposed = Math.min(total - confirmed, Math.max(0, report.n_criteria_proposed ?? 0));
  } else {
    confirmed = report.results.filter((row) => Boolean(row.resolution)).length;
    proposed = report.results.filter((row) => !row.resolution && GRADED.has(row.outcome)).length;
  }
  const ungraded = Math.max(0, total - confirmed - proposed);
  const noun = total === 1 ? "criterion" : "criteria";
  return {
    total,
    waiting,
    segments: [
      { id: "confirmed", label: "confirmed", value: confirmed },
      { id: "proposed", label: "proposed", value: proposed },
      { id: "ungraded", label: "not graded", value: ungraded },
    ],
    spoken: `${total} ${noun}: ${confirmed} confirmed, ${proposed} proposed, ${ungraded} not graded. ${waiting} waiting for you.`,
  };
}

export type CriterionState = "confirmed" | "proposed" | "waiting" | "not_assessed";

/** Where one criterion stands, in the report's own words. */
export function criterionState(row: Pick<ResultRowCommon, "outcome" | "resolution">, decisionRecorded = false): CriterionState {
  if (row.resolution) return "confirmed";
  if (row.outcome === "escalated") return "waiting";
  if (GRADED.has(row.outcome)) return decisionRecorded ? "confirmed" : "proposed";
  return "not_assessed";
}

export const CRITERION_STATE_LABEL: Record<CriterionState, string> = {
  confirmed: "Confirmed",
  proposed: "Proposed",
  waiting: "Waiting for you",
  not_assessed: "Not assessed",
};

export interface LevelStepsModel {
  steps: { name: string | null; reached: boolean; current: boolean }[];
  /** "Proficient, 3 of 4 points": what the steps show, in words. */
  label: string;
}

// More steps than this stop reading as a scale; the points are then written out only.
const MAX_POINT_STEPS = 8;

/**
 * A decided level as steps on its own points scale. The report row carries
 * the level's points and the most a level can give, not the rubric's list of
 * levels, so one step is one point. Null when the points are not whole or the
 * scale is too long to draw as steps.
 */
export function levelPointSteps(level: CriterionLevel | null | undefined): LevelStepsModel | null {
  if (!level || !level.name?.trim()) return null;
  const { points, max_points: max } = level;
  const label = `${level.name}, ${formatPoints(points)} of ${formatPoints(max)} points`;
  if (!Number.isInteger(points) || !Number.isInteger(max) || max < 2 || max > MAX_POINT_STEPS || points < 0 || points > max) {
    return { steps: [], label };
  }
  return {
    steps: Array.from({ length: max }, (_, index) => ({ name: null, reached: index < points, current: index === points - 1 })),
    label,
  };
}

/**
 * The rubric's own levels, lowest first, with the named level marked. Used
 * where the criterion carries its scale (criteria waiting for a judgment).
 */
export function levelScaleSteps(levels: readonly RubricLevel[] | null | undefined, currentName?: string | null): LevelStepsModel | null {
  if (!levels?.length) return null;
  const ordered = [...levels].sort((a, b) => a.points - b.points || a.level - b.level);
  const wanted = currentName?.trim().toLowerCase();
  const currentIndex = wanted ? ordered.findIndex((level) => level.name.trim().toLowerCase() === wanted) : -1;
  const names = ordered.map((level) => level.name).join(", ");
  return {
    steps: ordered.map((level, index) => ({ name: level.name, reached: currentIndex >= 0 && index <= currentIndex, current: index === currentIndex })),
    label: currentIndex >= 0
      ? `${ordered[currentIndex].name}, level ${currentIndex + 1} of ${ordered.length} (${names})`
      : `${ordered.length} levels: ${names}`,
  };
}

export interface SeverityCounts { high: number; med: number; low: number }

/**
 * Open findings by their most serious location, counted once per finding the
 * way the Findings filters count them. Comparison leads, source-age notes a
 * rubric does not count and undecided pairs are not findings.
 */
export function openFindingSeverity(flags: readonly FlagSummaryOut[]): SeverityCounts {
  const counted = flags.filter((flag) => !isOptionalComparisonLead(flag) && !isUncountedRecencyNote(flag) && !isLegacyUndecided(flag)
    && !flag.overridden && !flag.finding_confirmed);
  const rank: Record<FlagSummaryOut["severity"], number> = { high: 3, med: 2, low: 1 };
  const counts: SeverityCounts = { high: 0, med: 0, low: 0 };
  for (const cluster of clusterFlagFindings([...counted])) {
    const worst = cluster.flags.reduce((top, flag) => (rank[flag.severity] > rank[top] ? flag.severity : top), cluster.flags[0].severity);
    counts[worst] += 1;
  }
  return counts;
}

export interface PanelProgressModel {
  segments: { id: "submitted" | "draft" | "not_started"; label: string; value: number }[];
  spoken: string;
}

/** Score sheets: in, started, not started, in the same words the Panel page
 * uses for a sheet's state. */
export function panelProgress(summary: Pick<PanelSummaryOut, "assigned" | "submitted" | "drafts">): PanelProgressModel {
  const assigned = Math.max(0, summary.assigned);
  const submitted = Math.min(assigned, Math.max(0, summary.submitted));
  const drafts = Math.min(assigned - submitted, Math.max(0, summary.drafts));
  const notStarted = Math.max(0, assigned - submitted - drafts);
  return {
    segments: [
      { id: "submitted", label: SHEET_STATE_WORD.submitted.toLowerCase(), value: submitted },
      { id: "draft", label: SHEET_STATE_WORD.draft.toLowerCase(), value: drafts },
      { id: "not_started", label: SHEET_STATE_WORD.not_started.toLowerCase(), value: notStarted },
    ],
    spoken: `${submitted} of ${assigned} score ${assigned === 1 ? "sheet" : "sheets"} submitted`,
  };
}
