import { describe, expect, it } from "vitest";
import type { ManuscriptListItem, OverviewGroupOut, RubricListItem } from "../api/types";
import { processPosition } from "../domain/processSteps";
import { appliedRubricNames, panelFactsForCheck, queueSteps } from "./queueRow";

function row(patch: Partial<ManuscriptListItem> = {}): ManuscriptListItem {
  return {
    id: 1, group_label: "G-11", original_filename: "g11.pdf", ingest_status: "done", ingest_failure_reason: null,
    ingest_failure_detail: null, created_at: "2026-11-28T00:00:00Z", latest_check_run_id: null, latest_check_run_status: null,
    latest_done_check_run_id: null, latest_decision: null, latest_readiness: null, latest_done_rubric_family_id: null,
    escalations_awaiting_review: 0, program: null, ...patch,
  };
}

function position(steps: ReturnType<typeof queueSteps>) {
  const { index, step } = processPosition(steps!);
  return `${index}: ${step.label}, ${step.status ?? step.state}`;
}

const GROUPS: OverviewGroupOut[] = [{
  group_id: 4, group_name: "G-11",
  panelists: [
    { panelist_id: 1, display_name: "Dr. Lorna Reyes", deactivated_at: null },
    { panelist_id: 2, display_name: "Prof. Ana Cruz", deactivated_at: null },
    { panelist_id: 3, display_name: "Left Panel", deactivated_at: "2026-11-20T00:00:00Z" },
  ],
  latest_check: { check_run_id: 7, finished_at: null, sheets: [{ panelist_id: 1, state: "submitted" }, { panelist_id: 3, state: "submitted" }] },
}, {
  group_id: 5, group_name: "G-12", panelists: [], latest_check: { check_run_id: 9, finished_at: null, sheets: [] },
}];

describe("panelFactsForCheck", () => {
  it("counts only panelists still on the panel and their submitted sheets", () => {
    expect(panelFactsForCheck(GROUPS, 7)).toEqual({ assigned: 2, submitted: 1, href: "/panel/checks/7", chair: false });
  });

  it("is null for a group with nobody on its panel, and unknown otherwise", () => {
    expect(panelFactsForCheck(GROUPS, 9)).toBeNull();
    expect(panelFactsForCheck(GROUPS, 99)).toBeUndefined();
    expect(panelFactsForCheck(undefined, 7)).toBeUndefined();
    expect(panelFactsForCheck(GROUPS, null)).toBeUndefined();
  });
});

describe("queueSteps", () => {
  const known = { rubricConfirmed: true, panel: undefined };

  it("puts an unchecked manuscript at the Check step", () => {
    expect(position(queueSteps(row(), known))).toBe("3: Check, Start a check");
  });

  it("puts a manuscript still being prepared, or one that failed, at the Manuscript step", () => {
    expect(position(queueSteps(row({ ingest_status: "processing" }), known))).toBe("2: Manuscript, Preparing the file");
    const failed = queueSteps(row({ ingest_status: "failed" }), known)!;
    expect(position(failed)).toBe("2: Manuscript, Could not prepare the file");
    expect(failed[1].problem).toBe(true);
  });

  it("shows a running check at the Check step whatever is known about the panel", () => {
    expect(position(queueSteps(row({ latest_check_run_id: 7, latest_check_run_status: "semantic" }), known))).toBe("3: Check, Running");
  });

  it("puts a finished check at the Panel step whatever criteria are waiting, since the panel grades them", () => {
    const steps = queueSteps(row({ latest_check_run_id: 7, latest_check_run_status: "done", latest_done_check_run_id: 7, escalations_awaiting_review: 2 }), { rubricConfirmed: true, panel: { assigned: 2, submitted: 0 } });
    expect(position(steps)).toBe("5: Panel, Waiting for sheets (0 of 2 in)");
  });

  it("draws no stepper when review is done but the panel is not known", () => {
    const done = row({ latest_check_run_id: 7, latest_check_run_status: "done", latest_done_check_run_id: 7 });
    expect(queueSteps(done, known)).toBeNull();
  });

  it("moves to the Panel step while sheets are out, and past it when no panel is assigned", () => {
    const done = row({ latest_check_run_id: 7, latest_check_run_status: "done", latest_done_check_run_id: 7 });
    expect(position(queueSteps(done, { rubricConfirmed: true, panel: { assigned: 2, submitted: 1 } }))).toBe("5: Panel, Waiting for sheets (1 of 2 in)");
    const noPanel = queueSteps(done, { rubricConfirmed: true, panel: null })!;
    expect(position(noPanel)).toBe("5: Panel, Assign a panel");
    expect(noPanel[4].state).toBe("current");
  });

  it("treats a recorded decision as closing the review, even with criteria left open then", () => {
    const decided = row({ latest_check_run_id: 7, latest_check_run_status: "done", latest_done_check_run_id: 7, latest_decision: "approved", escalations_awaiting_review: 3 });
    const steps = queueSteps(decided, { rubricConfirmed: true, panel: null })!;
    expect(steps.map((step) => step.state)).toEqual(["done", "done", "done", "done", "done", "done"]);
  });
});

describe("appliedRubricNames", () => {
  const families = [
    { rubric_family_id: "fam-a", title: "Capstone Format" },
    { rubric_family_id: "fam-b", title: "SO Research" },
  ] as RubricListItem[];

  it("names every rubric of the finished check in the server's order", () => {
    expect(appliedRubricNames(row({ latest_done_rubric_family_ids: ["fam-b", "fam-a"] }), families)).toEqual(["SO Research", "Capstone Format"]);
  });

  it("falls back to the single family, and leaves out a rubric it cannot name", () => {
    expect(appliedRubricNames(row({ latest_done_rubric_family_id: "fam-a" }), families)).toEqual(["Capstone Format"]);
    expect(appliedRubricNames(row({ latest_done_rubric_family_ids: ["gone", "fam-a"] }), families)).toEqual(["Capstone Format"]);
    expect(appliedRubricNames(row(), families)).toEqual([]);
    expect(appliedRubricNames(row({ latest_done_rubric_family_id: "fam-a" }), undefined)).toEqual([]);
  });
});
