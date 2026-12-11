// The process one manuscript goes through, as six steps. The state of each
// step comes from the manuscript's own data, never from the page the
// instructor happens to be on, so every screen shows the same position.
import type { CheckRunStatus, Decision, PanelSummaryOut } from "../api/types";
import { DECISION_LABEL } from "./decisionTone";

export type ProcessStepId = "rubrics" | "manuscript" | "check" | "review" | "panel" | "result";
export type ProcessStepState = "done" | "current" | "waiting" | "not_needed";

export interface ProcessStep {
  id: ProcessStepId;
  label: string;
  state: ProcessStepState;
  // What the step needs or waits for; a fixed state word otherwise.
  status?: string;
  // Present only when the step has somewhere real to go.
  href?: string;
  // The step stopped on a failure the status line names.
  problem?: boolean;
  // A few words kept beside the label where no status line is drawn (the
  // compact header row), so the Panel step reads the same everywhere.
  brief?: string;
}

export const PROCESS_STEP_LABELS: Record<ProcessStepId, string> = {
  rubrics: "Rubrics",
  manuscript: "Manuscript",
  check: "Check",
  review: "Review",
  panel: "Panel",
  result: "Result",
};

export const PROCESS_STEP_ORDER: readonly ProcessStepId[] = ["rubrics", "manuscript", "check", "review", "panel", "result"];

export const PROCESS_STATE_WORDS: Record<Exclude<ProcessStepState, "current">, string> = {
  done: "Done",
  waiting: "Waiting",
  not_needed: "Not needed",
};

export const PROCESS_COPY = {
  landmark: "Process for this manuscript",
  position: (index: number, total: number, label: string) => `Step ${index} of ${total}: ${label}`,
  stepName: (index: number, total: number) => `Step ${index} of ${total}`,
  current: "current",
  uploadRubric: "Upload a rubric",
  confirmCriteria: "Confirm the criteria",
  addManuscript: "Add a manuscript",
  preparing: "Preparing the file",
  preparationFailed: "Could not prepare the file",
  confirmGroup: "Confirm the group",
  startCheck: "Start a check",
  queued: "Queued",
  running: "Running",
  stopped: "Check stopped",
  cancelled: "Cancelled",
  // The Panel step's own words, the same on every screen that shows it.
  noPanel: "Assign a panel",
  sheetsWaiting: (submitted: number, assigned: number) => `Waiting for sheets (${submitted} of ${assigned} in)`,
  sheetsBrief: (submitted: number, assigned: number) => `${submitted} of ${assigned} in`,
  noPanelBrief: "no panel yet",
  allSheetsBrief: "all in",
  allSheetsIn: "All sheets in",
  resultRecorded: "Result recorded",
  recordDecision: "The chair records the result",
} as const;

export interface ProcessFacts {
  rubric: { confirmed: boolean; uploaded?: boolean; href?: string };
  manuscript: { state: "none" | "preparing" | "failed" | "ready"; groupConfirmed?: boolean; href?: string };
  check: { status: CheckRunStatus | null; href?: string };
  // Counts are undefined while they are not known; an unknown count is
  // never read as zero.
  // The counts are accepted for callers that still pass them but are not
  // read: the step is done once the check is, because the panel does the
  // judging from there.
  review: { pendingCriteria?: number; openFindings?: number; href?: string };
  // Null when no panelist is assigned to the group yet: the next step is to
  // assign one. Undefined while that is not known (no report to read it from).
  panel: { assigned: number; submitted: number; href?: string; chair?: boolean } | null | undefined;
  result: { decision: Decision | null; href?: string };
}

const RUNNING: ReadonlySet<CheckRunStatus> = new Set(["ingesting", "structural", "semantic", "integrity", "aggregating"]);

function checkStatusLine(status: CheckRunStatus | null): { status: string; problem?: boolean } {
  if (status === null) return { status: PROCESS_COPY.startCheck };
  if (status === "queued") return { status: PROCESS_COPY.queued };
  if (status === "failed") return { status: PROCESS_COPY.stopped, problem: true };
  if (status === "cancelled") return { status: PROCESS_COPY.cancelled };
  return { status: RUNNING.has(status) ? PROCESS_COPY.running : PROCESS_COPY.startCheck };
}

export function buildProcessSteps(facts: ProcessFacts): ProcessStep[] {
  const checkDone = facts.check.status === "done";
  // The system's reading is ready as soon as the check is; the panel's sheets
  // and the chair's result carry the judging from there.
  const reviewDone = checkDone;
  const done: Record<ProcessStepId, boolean> = {
    rubrics: facts.rubric.confirmed,
    manuscript: facts.manuscript.state === "ready" && facts.manuscript.groupConfirmed !== false,
    check: checkDone,
    review: reviewDone,
    // A recorded result closes the panel step: the chair only records it once the panel has spoken.
    panel: facts.result.decision !== null || Boolean(facts.panel && facts.panel.assigned > 0 && facts.panel.submitted >= facts.panel.assigned),
    result: facts.result.decision !== null,
  };
  const currentId = PROCESS_STEP_ORDER.find((id) => !done[id]);

  function currentLine(id: ProcessStepId): { status?: string; problem?: boolean } {
    if (id === "rubrics") return { status: facts.rubric.uploaded ? PROCESS_COPY.confirmCriteria : PROCESS_COPY.uploadRubric };
    if (id === "manuscript") {
      if (facts.manuscript.state === "none") return { status: PROCESS_COPY.addManuscript };
      if (facts.manuscript.state === "preparing") return { status: PROCESS_COPY.preparing };
      if (facts.manuscript.state === "failed") return { status: PROCESS_COPY.preparationFailed, problem: true };
      return { status: PROCESS_COPY.confirmGroup };
    }
    if (id === "check") return checkStatusLine(facts.check.status);
    if (id === "review") return {};
    if (id === "panel") return { status: facts.panel && facts.panel.assigned > 0 ? PROCESS_COPY.sheetsWaiting(facts.panel.submitted, facts.panel.assigned) : facts.panel === null ? PROCESS_COPY.noPanel : PROCESS_STATE_WORDS.waiting };
    return { status: PROCESS_COPY.recordDecision };
  }

  const hrefs: Record<ProcessStepId, string | undefined> = {
    rubrics: facts.rubric.href,
    manuscript: facts.manuscript.href,
    check: facts.check.href,
    review: facts.review.href,
    panel: facts.panel?.href,
    result: facts.result.href,
  };

  // The Panel step says how many sheets are in whether it is current or
  // still waiting behind review, so no screen shows a bare "Waiting" for it.
  const panelWaiting = facts.panel && facts.panel.assigned > 0
    ? PROCESS_COPY.sheetsWaiting(facts.panel.submitted, facts.panel.assigned)
    : facts.panel === null ? PROCESS_COPY.noPanel : PROCESS_STATE_WORDS.waiting;

  // "All sheets in" is only true when every assigned sheet is; a recorded
  // result can come first, and then it says so instead.
  const allIn = Boolean(facts.panel && facts.panel.assigned > 0 && facts.panel.submitted >= facts.panel.assigned);
  const panelBrief = facts.panel === null ? PROCESS_COPY.noPanelBrief
    : facts.panel && facts.panel.assigned > 0
      ? allIn ? PROCESS_COPY.allSheetsBrief : done.panel ? PROCESS_COPY.resultRecorded : PROCESS_COPY.sheetsBrief(facts.panel.submitted, facts.panel.assigned)
      : undefined;

  return PROCESS_STEP_ORDER.map((id) => {
    const base = { id, label: PROCESS_STEP_LABELS[id], href: hrefs[id], ...(id === "panel" && panelBrief ? { brief: panelBrief } : {}) };
    if (done[id]) {
      const status = id === "result" && facts.result.decision
        ? DECISION_LABEL[facts.result.decision] 
        : id === "panel" ? (allIn ? PROCESS_COPY.allSheetsIn : PROCESS_COPY.resultRecorded) : PROCESS_STATE_WORDS.done;
      return { ...base, state: "done" as const, status };
    }
    if (id === currentId) return { ...base, state: "current" as const, ...currentLine(id) };
    return { ...base, state: "waiting" as const, status: id === "panel" ? panelWaiting : PROCESS_STATE_WORDS.waiting };
  });
}

/** The step a compact summary names: the current one, or the last when all
 * are done or not needed. */
export function processPosition(steps: readonly ProcessStep[]): { index: number; step: ProcessStep } {
  const current = steps.findIndex((step) => step.state === "current");
  const index = current >= 0 ? current : steps.length - 1;
  return { index: index + 1, step: steps[index] };
}

/** The Panel step's facts from a report's panel summary, the one source for
 * every screen. Nobody on the group's panel: "No panel yet". Sheets out:
 * "Waiting for sheets (a of b in)", whether or not review is finished. All
 * submitted: "All sheets in". */
export function panelProcessFacts(summary: PanelSummaryOut | null | undefined, checkRunId: number): ProcessFacts["panel"] {
  if (!summary || summary.assigned <= 0) return null;
  return { assigned: summary.assigned, submitted: summary.submitted, href: `/panel/checks/${checkRunId}` };
}
