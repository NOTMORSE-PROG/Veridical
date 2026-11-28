import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { RerunEstimateOut } from "../api/types";
import {
  effectiveRoles, estimateBlocksStart, estimateState, fallbackRole, moveRubric, noRubricCounts, rerunRubricSet,
  sameRubricSet, toggleRubric,
} from "./rubricSelection";

const ESTIMATE: RerunEstimateOut = {
  items: [],
  total_estimated_calls: 6,
  manuscripts_with_no_estimate: 0,
  rubrics: [
    { rubric_id: 1, title: "General", ai_graded_criteria: 4, presentation_criteria: 0, counts_toward_readiness: true, predicted_grading_calls: 3, predicted_grading_calls_worst_case: 9 },
    { rubric_id: 2, title: "Outcomes", ai_graded_criteria: 3, presentation_criteria: 1, counts_toward_readiness: false, predicted_grading_calls: 3, predicted_grading_calls_worst_case: 8 },
  ],
  predicted_calls_typical: 6,
  predicted_calls_worst_case: 17,
  calls_remaining: 40,
  daily_limit: 200,
  fits_remaining_quota: true,
  fits_typical: true,
  integrity_checks_included: true,
};

describe("rubric roles", () => {
  it("counts a rubric checked alone, and reports a student outcome rubric only beside another", () => {
    expect(fallbackRole("student_outcome", 1)).toBe("counts");
    expect(fallbackRole("student_outcome", 2)).toBe("reported_only");
    expect(fallbackRole("general", 3)).toBe("counts");
    expect(fallbackRole(undefined, 2)).toBe("counts");
  });

  it("takes the instructor's choice first, then the server's default, then the kind", () => {
    const kinds = { 1: "general" as const, 2: "student_outcome" as const, 3: "student_outcome" as const };
    expect(effectiveRoles({ selected: [1, 2, 3], overrides: { 2: "counts" }, estimate: ESTIMATE, kinds }))
      .toEqual({ 1: "counts", 2: "counts", 3: "reported_only" });
    expect(effectiveRoles({ selected: [1, 2], overrides: {}, estimate: ESTIMATE, kinds }))
      .toEqual({ 1: "counts", 2: "reported_only" });
  });

  it("flags a selection where nothing counts toward readiness", () => {
    expect(noRubricCounts([1, 2], { 1: "reported_only", 2: "reported_only" })).toBe(true);
    expect(noRubricCounts([1, 2], { 1: "counts", 2: "reported_only" })).toBe(false);
    expect(noRubricCounts([], {})).toBe(false);
  });

  it("moves a rubric up or down and toggles it in or out", () => {
    expect(moveRubric([1, 2, 3], 3, -1)).toEqual([1, 3, 2]);
    expect(moveRubric([1, 2, 3], 1, -1)).toEqual([1, 2, 3]);
    expect(moveRubric([1, 2, 3], 1, 1)).toEqual([2, 1, 3]);
    expect(toggleRubric([1, 2], 2)).toEqual([1]);
    expect(toggleRubric([1], 2)).toEqual([1, 2]);
  });
});

describe("estimate states", () => {
  const base = { enabled: true, testMode: false, isPending: false, error: null };

  it("says nothing until there is a manuscript and a rubric, and nothing to spend in test mode", () => {
    expect(estimateState({ ...base, enabled: false, data: ESTIMATE }).kind).toBe("idle");
    expect(estimateState({ ...base, testMode: true, data: undefined }).kind).toBe("test_mode");
  });

  it("waits while the estimate loads and blocks Start meanwhile", () => {
    const state = estimateState({ ...base, isPending: true, data: undefined });
    expect(state.kind).toBe("loading");
    expect(estimateBlocksStart(state)).toBe("Working out the estimate.");
  });

  it("judges the fit on the worst case, with the typical number as context", () => {
    const fits = estimateState({ ...base, data: ESTIMATE });
    expect(fits).toEqual({ kind: "fits", worst: 17, typical: 6, left: 40, limit: 200, integrityIncluded: true });
    expect(estimateBlocksStart(fits)).toBeNull();
    // The typical cost fits, the worst case does not: refused.
    const over = estimateState({ ...base, data: { ...ESTIMATE, calls_remaining: 10, fits_remaining_quota: false, fits_typical: true } });
    expect(over).toEqual({ kind: "over", worst: 17, typical: 6, left: 10 });
    expect(estimateBlocksStart(over)).not.toBeNull();
  });

  it("never assumes a fit when the budget could not be read, and lets Start through", () => {
    const state = estimateState({ ...base, data: { ...ESTIMATE, calls_remaining: null, fits_remaining_quota: null } });
    expect(state.kind).toBe("unavailable");
    expect(estimateBlocksStart(state)).toBeNull();
    expect(estimateState({ ...base, error: new Error("offline"), data: undefined }).kind).toBe("unavailable");
  });

  it("shows the server's own refusal of the selection and blocks Start", () => {
    const refusal = new ApiError(422, "invalid_rubric_selection", "One check can apply at most 5 rubrics. Choose fewer, or run a second check for the rest.");
    const state = estimateState({ ...base, error: refusal, data: undefined });
    expect(state).toEqual({ kind: "refused", message: refusal.message });
    expect(estimateBlocksStart(state)).toBe("This selection cannot be checked as it is.");
  });
});

describe("Run again rubric sets", () => {
  const families = [
    { id: 30, rubric_family_id: "fam-a", is_active: true },
    { id: 31, rubric_family_id: "fam-b", is_active: true },
    { id: 32, rubric_family_id: "fam-c", is_active: false },
  ];

  it("re-applies the last check's rubrics at their active versions, keeping each role", () => {
    const set = rerunRubricSet({
      latest_done_rubric_ids: [10, 11],
      latest_done_rubric_family_ids: ["fam-a", "fam-b"],
      latest_done_rubric_roles: { 10: "counts", 11: "reported_only" },
    }, families, { id: 30, rubric_family_id: "fam-a" });
    expect(set).toEqual({ rubricIds: [30, 31], roles: { 30: "counts", 31: "reported_only" }, leftOut: 0 });
  });

  it("leaves out a rubric whose family has no active version, and says how many", () => {
    const set = rerunRubricSet({
      latest_done_rubric_ids: [10, 12],
      latest_done_rubric_family_ids: ["fam-a", "fam-c"],
      latest_done_rubric_roles: { 10: "counts", 12: "reported_only" },
    }, families, { id: 30, rubric_family_id: "fam-a" });
    expect(set).toEqual({ rubricIds: [30], roles: { 30: "counts" }, leftOut: 1 });
  });

  it("keeps an older check on its primary rubric alone, as before", () => {
    expect(rerunRubricSet({}, families, { id: 30, rubric_family_id: "fam-a" })).toBeNull();
  });

  it("compares two sets by rubric and role", () => {
    const a = { rubricIds: [30, 31], roles: { 30: "counts" as const, 31: "reported_only" as const }, leftOut: 0 };
    expect(sameRubricSet(a, { ...a })).toBe(true);
    expect(sameRubricSet(a, { ...a, roles: { 30: "counts", 31: "counts" } })).toBe(false);
    expect(sameRubricSet(null, null)).toBe(true);
  });
});
