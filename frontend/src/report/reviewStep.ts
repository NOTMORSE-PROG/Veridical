// F8/4h/4w: URL-selected presentation, never a completion or scoring state.
// `tab` names the view in the review workspace's tab bar. The workspace is
// read only for the instructor (D-043): the panel grades the criteria, so
// there is no step for judging them, and an address that still names one
// opens the recorded grades instead. "decision" keeps its id so saved
// addresses work; it now shows the panel and the chair's result.
export const REPORT_STEPS = [
  { id: "findings", target: "integrity-signals", label: "Inspect findings", tab: "Findings" },
  { id: "grades", target: "criteria-results-heading", label: "Read the recorded grades", tab: "Grades" },
  { id: "decision", target: "final-decision", label: "Panel and result", tab: "Panel and result" },
] as const;

/** Ids of the workspace's tab bar and of the panel each tab controls. */
export const WORKSPACE_TABS_ID = "workspace-step";
export type ReportStep = typeof REPORT_STEPS[number]["id"];

export const WORKSPACE_STEP_PARAM = "step";

export function reportStep(search: string, hash: string): ReportStep {
  const target = hash.replace(/^#/, "");
  const exact = REPORT_STEPS.find(step => step.target === target);
  if (exact) return exact.id;
  if (/^(?:criterion-record-|judgment-revision-|signal-saved-source-|signal-resolution-|signal-criterion-open-|escalated-heading|review-criteria)/.test(target)) return "grades";
  if (/^comparison-lead-/.test(target)) return "findings";
  const requested = new URLSearchParams(search).get("review_step");
  if (requested === "criteria") return "grades";
  return REPORT_STEPS.find(step => step.id === requested)?.id ?? "grades";
}

function namedStep(value: string | null): ReportStep | null {
  if (value === "criteria") return "grades";
  return REPORT_STEPS.find(step => step.id === value)?.id ?? null;
}

// The manuscript review workspace shows one step at a time. Finding, match
// and filter addresses always belong to the findings step; an address that
// names no step opens on the findings while some are open, then on the panel.
export function workspaceStep(params: URLSearchParams, work: { openFindings: number } | undefined): ReportStep | null {
  const view = params.get("view");
  if (view === "queue" || view === "finding" || view === "matches" || params.get("panel") === "explore") return "findings";
  // A decision-view address keeps its step even if it still carries a stale
  // finding selection; only finding addresses without one open the finding.
  if (view !== "decision" && (params.has("finding") || params.has("flag"))) return "findings";
  // Opening saved records or one criterion is a more specific request than
  // the step the instructor was on when they asked for it.
  if (params.has("criterion_record") || params.has("criterion")) return "grades";
  const named = namedStep(params.get(WORKSPACE_STEP_PARAM));
  if (named) return named;
  if (!work) return null;
  if (view !== "decision" && work.openFindings > 0) return "findings";
  return "decision";
}

export function workspaceStepPath(checkRunId: number, step: ReportStep, hash?: string): string {
  const search = step === "findings" ? "view=queue&pane=review" : `view=decision&${WORKSPACE_STEP_PARAM}=${step}&pane=review`;
  return `/report/${checkRunId}/document?${search}${hash ? `#${hash}` : ""}`;
}
