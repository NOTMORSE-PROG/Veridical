// What the instructor reads about a check's panel (D-043): who is on it, who
// is its chair, what the chair recorded, and the one thing to do next. The
// instructor sets the panel up and reads the result; the panel judges and the
// chair records. Pure, so every screen says the same thing.
import type { ComparisonPanelistOut, PanelChairOut, ReportOut, ResultRecordOut } from "../api/types";

/** Where the instructor goes to assign a panel or name a chair. */
export const PANEL_PAGE_PATH = "/panel";

export const PANEL_STATUS_COPY = {
  title: "Panel and result",
  intro: "The panel grades on score sheets and the group's chair records the result. You set the panel up and read what they recorded.",
  panelHeading: "Panel",
  chairHeading: "Chair",
  noMembers: "Nobody is on this group's panel yet.",
  noChair: "No chair is named yet.",
  chairOff: "The chair's account is switched off.",
  chairMark: "chair",
  resultHeading: "Recorded result",
  noResult: "No result recorded yet",
  suggestionHeading: "System's suggestion",
  suggestionFallback: "This band is the system's reading of the checks. The panel's sheets and the chair's result decide.",
  openPanelPage: "Open the Panel page",
  openComparison: "Open the panel comparison",
  recordedNoteHeading: "Chair's note",
  earlierNoteHeading: "Decision note",
  missingHeading: "Sheets not in when it was recorded",
  noneMissing: "None, every sheet was in.",
  legacyBasis: "Recorded before the panel took over judging.",
} as const;

export type PanelStepId = "assign_panel" | "name_chair" | "waiting_sheets" | "waiting_chair" | "result_recorded";

export interface PanelStep {
  id: PanelStepId;
  label: string;
  detail?: string;
  // Where the instructor goes for this step; absent when nothing is theirs to do.
  to?: string;
}

/** The result as the report stores it, falling back to the older decision
 * fields for a report that predates the record. */
export function reportResult(report: Pick<ReportOut, "result_record" | "decision" | "decided_at" | "decision_note">): ResultRecordOut | null {
  if (report.result_record) return report.result_record;
  if (!report.decision) return null;
  return { decision: report.decision, note: report.decision_note, recorded_by_name: null, recorded_by_role: "instructor", recorded_at: report.decided_at, missing_sheets: null };
}

/** Who recorded it, in one line. A result an instructor recorded before the
 * panel took over says so. */
export function resultByline(result: ResultRecordOut): string {
  if (result.recorded_by_role === "panel_chair") return result.recorded_by_name ? `Recorded by ${result.recorded_by_name} (panel chair)` : "Recorded by the panel chair";
  return result.recorded_by_name ? `Recorded earlier by ${result.recorded_by_name} (instructor)` : "Recorded earlier by an instructor";
}

export interface PanelFacts {
  assigned: number;
  submitted: number;
  // Undefined while the chair is not known (the panel read is loading or failed).
  chair: Pick<PanelChairOut, "display_name" | "deactivated"> | null | undefined;
  recorded: boolean;
  checkRunId: number;
}

function sheets(count: number): string {
  return `${count} ${count === 1 ? "sheet" : "sheets"}`;
}

/** The next facilitation step, in the order things can actually happen: a
 * panel, then its chair, then the sheets, then the chair's record. */
export function panelNextStep(facts: PanelFacts): PanelStep {
  if (facts.recorded) return { id: "result_recorded", label: "Result recorded" };
  if (facts.assigned <= 0) return { id: "assign_panel", label: "Assign a panel", detail: "A panel has to grade this group's check before a result can be recorded.", to: PANEL_PAGE_PATH };
  if (facts.chair === null) return { id: "name_chair", label: "Name a chair", detail: "The chair records the group's result.", to: PANEL_PAGE_PATH };
  if (facts.chair?.deactivated) return { id: "name_chair", label: "Name a chair", detail: PANEL_STATUS_COPY.chairOff + " Name another, or switch the account back on.", to: PANEL_PAGE_PATH };
  const missing = Math.max(0, facts.assigned - facts.submitted);
  if (missing > 0) return { id: "waiting_sheets", label: `Waiting for ${sheets(missing)}`, detail: `${facts.submitted} of ${facts.assigned} submitted.`, to: `/panel/checks/${facts.checkRunId}` };
  return { id: "waiting_chair", label: "Waiting for the chair", detail: facts.chair ? `Every sheet is in. ${facts.chair.display_name} records the result.` : "Every sheet is in. The chair records the result." };
}

/** Members who are on the panel now, in the order the comparison lists them. */
export function currentMembers(panelists: readonly ComparisonPanelistOut[] | undefined): ComparisonPanelistOut[] {
  return (panelists ?? []).filter(member => member.on_panel);
}
