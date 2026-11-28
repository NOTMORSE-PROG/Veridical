// Screen 4e (V-108): the rules of the multi-rubric picker, kept apart from
// the dialog so each one can be tested on its own. The server decides the
// real default role and the real fit; these only say what to show until it
// answers, and how to read its answer.
import { ApiError } from "../api/client";
import type { ManuscriptListItem, RerunEstimateOut, RubricKind, RubricListItem, RubricRole } from "../api/types";

/** What the server does when no role is sent: a rubric checked alone always
 * counts; otherwise a student outcome rubric is reported only. Shown only
 * until the estimate returns the server's own default. */
export function fallbackRole(kind: RubricKind | undefined, selectedCount: number): RubricRole {
  if (selectedCount <= 1) return "counts";
  return kind === "student_outcome" ? "reported_only" : "counts";
}

export function effectiveRoles({ selected, overrides, estimate, kinds }: {
  selected: readonly number[];
  overrides: Readonly<Record<number, RubricRole>>;
  estimate: RerunEstimateOut | undefined;
  kinds: Readonly<Record<number, RubricKind | undefined>>;
}): Record<number, RubricRole> {
  const fromServer = new Map((estimate?.rubrics ?? []).map((item) => [item.rubric_id, item.counts_toward_readiness]));
  return Object.fromEntries(selected.map((id) => {
    if (overrides[id]) return [id, overrides[id]];
    const server = fromServer.get(id);
    if (server !== undefined) return [id, server ? "counts" : "reported_only"];
    return [id, fallbackRole(kinds[id], selected.length)];
  }));
}

export function noRubricCounts(selected: readonly number[], roles: Readonly<Record<number, RubricRole>>): boolean {
  return selected.length > 0 && selected.every((id) => roles[id] === "reported_only");
}

/** Moves one id up (-1) or down (+1); the first id is the primary rubric. */
export function moveRubric(selected: readonly number[], id: number, delta: -1 | 1): number[] {
  const index = selected.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= selected.length) return [...selected];
  const next = [...selected];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function toggleRubric(selected: readonly number[], id: number): number[] {
  return selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
}

export type EstimateState =
  | { kind: "idle" }
  | { kind: "test_mode" }
  | { kind: "loading" }
  // The server refused the selection itself (too many rubrics, none counts).
  | { kind: "refused"; message: string }
  | { kind: "unavailable" }
  | { kind: "fits"; worst: number; typical: number; left: number; limit: number | null; integrityIncluded: boolean }
  | { kind: "over"; worst: number; typical: number; left: number };

export function estimateState({ enabled, testMode, isPending, error, data }: {
  enabled: boolean;
  testMode: boolean;
  isPending: boolean;
  error: unknown;
  data: RerunEstimateOut | undefined;
}): EstimateState {
  if (!enabled) return { kind: "idle" };
  if (testMode) return { kind: "test_mode" };
  if (error instanceof ApiError && error.code === "invalid_rubric_selection") return { kind: "refused", message: error.message };
  if (error) return { kind: "unavailable" };
  if (isPending || !data) return { kind: "loading" };
  const left = data.calls_remaining;
  const worst = data.predicted_calls_worst_case ?? data.predicted_calls ?? data.total_estimated_calls;
  const typical = data.predicted_calls_typical ?? data.predicted_calls ?? data.total_estimated_calls;
  // The fit is judged on the worst case; when the budget could not be read
  // the fit is unknown and is never assumed.
  if (left === null || left === undefined || data.fits_remaining_quota === null || data.fits_remaining_quota === undefined) {
    return { kind: "unavailable" };
  }
  if (!data.fits_remaining_quota) return { kind: "over", worst, typical, left };
  return { kind: "fits", worst, typical, left, limit: data.daily_limit ?? null, integrityIncluded: data.integrity_checks_included ?? false };
}

/** Start waits for an answer, and stops for a selection that cannot run. */
export function estimateBlocksStart(state: EstimateState): string | null {
  if (state.kind === "loading") return "Working out the estimate.";
  if (state.kind === "refused") return "This selection cannot be checked as it is.";
  if (state.kind === "over") return "Not enough AI requests left today for this selection.";
  return null;
}

export function requestsWord(count: number): string {
  return count === 1 ? "AI request" : "AI requests";
}

export interface RerunRubricSet {
  rubricIds: number[];
  roles: Record<number, RubricRole>;
  // Rubrics of the earlier check whose family has no active version now.
  leftOut: number;
}

/** Run again (V-108): the rubrics the manuscript's last finished check
 * applied, each moved to its family's active version (only an active version
 * can start a check), with the role it had. The primary rubric is the one the
 * re-run is for. Null for a check recorded before several rubrics existed,
 * which re-runs on the primary rubric alone, as before. */
export function rerunRubricSet(
  manuscript: Pick<ManuscriptListItem, "latest_done_rubric_ids" | "latest_done_rubric_family_ids" | "latest_done_rubric_roles">,
  families: readonly Pick<RubricListItem, "id" | "rubric_family_id" | "is_active">[],
  primary: Pick<RubricListItem, "id" | "rubric_family_id">,
): RerunRubricSet | null {
  const ids = manuscript.latest_done_rubric_ids ?? [];
  const familyIds = manuscript.latest_done_rubric_family_ids ?? [];
  if (ids.length === 0 || familyIds.length !== ids.length) return null;
  const rubricIds: number[] = [];
  const roles: Record<number, RubricRole> = {};
  let leftOut = 0;
  ids.forEach((oldId, index) => {
    const familyId = familyIds[index];
    const target = familyId === primary.rubric_family_id
      ? primary.id
      : families.find((family) => family.rubric_family_id === familyId && family.is_active)?.id;
    if (target === undefined) { leftOut += 1; return; }
    if (rubricIds.includes(target)) return;
    rubricIds.push(target);
    const role = manuscript.latest_done_rubric_roles?.[String(oldId)];
    if (role === "counts" || role === "reported_only") roles[target] = role;
  });
  // The re-run is for the primary rubric, so it leads the report.
  const primaryIndex = rubricIds.indexOf(primary.id);
  if (primaryIndex > 0) { rubricIds.splice(primaryIndex, 1); rubricIds.unshift(primary.id); }
  if (primaryIndex < 0) rubricIds.unshift(primary.id);
  return { rubricIds, roles, leftOut };
}

export function sameRubricSet(a: RerunRubricSet | null, b: RerunRubricSet | null): boolean {
  const key = (set: RerunRubricSet | null) => set ? set.rubricIds.map((id) => `${id}:${set.roles[id] ?? ""}`).join(",") : "";
  return key(a) === key(b);
}
