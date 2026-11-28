// Words and figures for the Overview, worked out from the API responses only.
// Nothing here invents a number: a figure the API does not send is left out
// and the card says so.
import type { OriginalityBand, OriginalityOverview, QuotaStatus } from "../api/types";
import type { DashboardStats } from "../dashboard/useDashboard";
import type { ReviewDeskQueue } from "../dashboard/useReviewDesk";
import { UNSET_PROGRAM_FILTER } from "../config/ui";
import { CHART_BAND_LABELS, CHART_BAND_ORDER, type ChartBand } from "../ui/charts";

export const OVERVIEW_COPY = {
  title: "Overview",
  addManuscript: "Add manuscript",
  startCheck: "Start a check",
  queueHeading: "Work queue",
  queueError: "Queue counts could not be loaded",
  errorBody: "Your work has not changed.",
  tryAgain: "Try again",
  readinessTitle: "Readiness of checked manuscripts",
  rubricTitle: "Rubric pass marks",
  sectionTitle: "Originality and reuse",
  sectionIntro: "Shared wording found against your Library. A match is a place to look, not a conclusion.",
  bandsTitle: "Manuscripts by matched passages",
  recordsTitle: "Most matched Library records",
  programTitle: "By program",
  findingsTitle: "Reuse findings by state",
  panelTitle: "Panel score sheets",
  quotaTitle: "AI requests today",
  noChecked: "No checked manuscripts yet.",
  noLibrary: "Nothing in the Library to compare against. Originality checks need Library manuscripts.",
  noRecordMatched: "No Library record was matched in your latest checks.",
  noReuseFinding: "No reuse finding was saved in your latest checks.",
  openLibrary: "Open Library",
  openManuscripts: "Open Manuscripts",
  openBudget: "Open AI budget",
  testMode: "Test mode is on. These figures are not live provider usage.",
  notAvailable: "Not available yet",
  rubricUnavailable: "VERIDICAL does not count pass marks across manuscripts yet. Each report shows its own rubric points.",
  panelUnavailable: "VERIDICAL does not count panel score sheets across manuscripts yet.",
  firstUseRubricTitle: "Start with a rubric",
  firstUseRubricBody: "VERIDICAL reads your rubric into criteria, checks a manuscript against them, and shows you the evidence. You make every judgment and the final decision.",
  firstUseRubricAction: "Upload a rubric",
  firstUseManuscriptTitle: "Add your first manuscript",
  firstUseManuscriptBody: "Your rubric is ready. Add a manuscript to run the first check.",
  setupError: "Your setup could not be loaded",
} as const;

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

export function manuscriptsWord(count: number): string {
  return plural(count, "manuscript", "manuscripts");
}

export interface QueueTile {
  queue: ReviewDeskQueue;
  label: string;
  count: number;
  // Matches the Manuscripts page's own link for that queue.
  href: string;
}

// Same queue ids, labels and counts as the Manuscripts page.
const QUEUE_ORDER: ReadonlyArray<{ queue: ReviewDeskQueue; label: string; count: (stats: DashboardStats) => number }> = [
  { queue: "needs_review", label: "Needs you", count: (stats) => stats.needs_attention_count },
  { queue: "not_checked", label: "Not checked", count: (stats) => stats.not_checked_count },
  { queue: "checking", label: "In progress", count: (stats) => stats.checking_count },
  { queue: "ready_to_decide", label: "Ready to decide", count: (stats) => stats.ready_to_decide_count },
  { queue: "complete", label: "Complete", count: (stats) => stats.complete_queue_count },
];

export function queueTiles(stats: DashboardStats): QueueTile[] {
  return QUEUE_ORDER.map(({ queue, label, count }) => ({
    queue,
    label,
    count: Math.max(0, count(stats)),
    href: `/dashboard?queue=${queue}`,
  }));
}

export interface ReadinessFigures {
  checked: number;
  segments: { band: ChartBand; value: number }[];
  takeaway: string;
}

const BAND_COUNT: Record<ChartBand, (stats: DashboardStats) => number> = {
  ready: (stats) => stats.ready_count,
  conditionally_ready: (stats) => stats.conditionally_ready_count,
  not_ready: (stats) => stats.not_ready_count,
  needs_review: (stats) => stats.needs_review_count,
};

export function readinessFigures(stats: DashboardStats): ReadinessFigures {
  const segments = CHART_BAND_ORDER.map((band) => ({ band, value: Math.max(0, BAND_COUNT[band](stats)) }));
  const checked = Math.max(0, stats.manuscripts_checked);
  // "Most" means more than half, so a near tie is never called a majority.
  const majority = segments.find((segment) => segment.value * 2 > checked);
  const takeaway = majority
    ? `${checked} checked. Most are ${CHART_BAND_LABELS[majority.band]}.`
    : `${checked} checked. No band holds most of them.`;
  return { checked, segments, takeaway };
}

export function notCheckedNote(stats: DashboardStats): string | null {
  const count = Math.max(0, stats.not_checked_count);
  if (count === 0) return null;
  return `${count} ${plural(count, "manuscript has", "manuscripts have")} not been checked yet.`;
}

/** The drill-down list's address on the Overview. */
export function originalityListPath(filter: { band?: OriginalityBand; program?: string | null }): string {
  const params = new URLSearchParams();
  if (filter.band) params.set("band", filter.band);
  if (filter.program !== undefined) params.set("program", filter.program ?? UNSET_PROGRAM_FILTER);
  return `/overview?${params.toString()}#originality-list`;
}

export const UNSET_PROGRAM_LABEL = "Not set";

export function programLabel(program: string | null): string {
  return program ?? UNSET_PROGRAM_LABEL;
}

/** Nothing in the Library and nothing compared: zero matches mean nothing here. */
export function nothingToCompare(overview: OriginalityOverview): boolean {
  return overview.summary.compared === 0 && overview.summary.library.records_now === 0;
}

export function bandsTakeaway(overview: OriginalityOverview): string {
  const checked = overview.summary.manuscripts_checked;
  const none = overview.distribution.find((entry) => entry.band === "none")?.manuscripts ?? 0;
  return `${none} of ${checked} ${plural(none, "has", "have")} no matched passage.`;
}

export function notComparedNote(overview: OriginalityOverview): string | null {
  const { nothing_to_compare: skipped } = overview.summary;
  if (skipped.total === 0) return null;
  const reasons = skipped.reasons.filter((reason) => reason.count > 0)
    .map((reason) => `${reason.label} (${reason.count})`);
  const head = `${skipped.total} ${plural(skipped.total, "manuscript was", "manuscripts were")} not compared`;
  return reasons.length > 0 ? `${head}: ${reasons.join("; ")}.` : `${head}.`;
}

export function partlyComparedNote(overview: OriginalityOverview): string | null {
  const partly = overview.summary.partly_compared.total;
  if (partly === 0) return null;
  return `${partly} ${plural(partly, "manuscript was", "manuscripts were")} compared only in part.`;
}

export function quotaResetTime(quota: QuotaStatus): string | null {
  const reset = new Date(quota.reset_at);
  if (Number.isNaN(reset.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(reset);
}
