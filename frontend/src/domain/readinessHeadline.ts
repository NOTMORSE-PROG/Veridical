// V-087: when the band is Needs Review, the headline says why in one line,
// from the report's own record (partial checks, unread pages, grades).
import type { ReportOut } from "../api/types";
import { originalityCoverageNote } from "../report/originalityCoverage";

type HeadlineReport = Pick<ReportOut, "status" | "results" | "integrity_modules" | "integrity_check_status" | "pending_review_count" | "originality_scope" | "n_criteria_confirmed" | "n_criteria_proposed">;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function needsReviewReason(report: HeadlineReport): string | null {
  if (report.status !== "needs_review") return null;
  const parts: string[] = [];
  // A check that compared no text at all did not run "in part"; it is named
  // on its own (BUG-553).
  const comparedNothing = originalityCoverageNote(report)?.none ? 1 : 0;
  const partial = (report.integrity_modules ?? []).filter((module) => (module.state === "partial" || module.state === "incomplete")
    && !(comparedNothing && module.check_kind === "originality_reuse")).length;
  // Several checks usually skip the same pages, so the unread count is the union.
  const pages = new Set<number>();
  let largestCount = 0;
  for (const status of report.integrity_check_status ?? []) {
    for (const page of status.source_pages_unassessed ?? []) if (Number.isSafeInteger(page)) pages.add(page);
    largestCount = Math.max(largestCount, status.n_source_pages_unassessed ?? 0);
  }
  const unread = pages.size || largestCount;
  if (partial > 0) {
    parts.push(unread > 0 ? `${plural(partial, "check", "checks")} could not read ${plural(unread, "page", "pages")}` : `${plural(partial, "check", "checks")} ran only in part`);
  }
  if (comparedNothing) parts.push(`${plural(comparedNothing, "check", "checks")} could not compare any text`);
  const total = report.results.length;
  if (total > 0 && report.n_criteria_confirmed !== undefined) {
    // "Confirmed" and "proposed" are the report's words everywhere: a grade a
    // person stands behind, and one the system suggested that nobody has
    // confirmed yet (the source of any "Suggested" points).
    parts.push(`${report.n_criteria_confirmed} of ${plural(total, "criterion", "criteria")} confirmed`);
    if ((report.n_criteria_proposed ?? 0) > 0) parts.push(`${report.n_criteria_proposed} with a proposed grade`);
  } else if (total > 0) {
    const graded = report.results.filter((row) => row.outcome === "passed" || row.outcome === "failed").length;
    parts.push(`${graded} of ${plural(total, "criterion", "criteria")} graded`);
  }
  if (report.pending_review_count > 0) parts.push(`${report.pending_review_count} left for the panel`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
