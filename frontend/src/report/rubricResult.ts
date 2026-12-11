// V-108 (D-038): what a rubric section may say about its pass mark. A result
// is stated only for recorded points; automatic points give a suggestion at
// most, and a partial sum states nothing.
import type { PanelState, RubricSection } from "../api/types";
import type { SignalIconName } from "../ui/icons";
import { systemPoints } from "./reportVisualData";
import { RESULT_AFTER_CONFIRMATION, RESULT_AFTER_CONFIRMATION_SHORT } from "../rubric/rubricCopy";

export const RUBRIC_POINTS_SEPARATION = "These are each rubric's own points. They are separate from the readiness band.";

interface ResultWords {
  short: string;
  long: string;
  icon: SignalIconName;
}

/** The panel's reading against the pass mark (D-043): the mean of the
 * submitted score sheets, stated once at least one sheet is in. */
export const PANEL_RESULT_WORDS: Record<PanelState, ResultWords> = {
  met: { short: "Met", long: "Met: the panel's points reach the pass mark", icon: "check-circle" },
  below: { short: "Below the pass mark", long: "Below the pass mark by the panel's points", icon: "cross-circle" },
  waiting: { short: "Waiting for the panel", long: "Waiting for the panel: no score sheet is submitted yet", icon: "clock" },
};

/** How many sheets the panel's points come from, or null before any. */
export function panelSheetsText(section: Pick<RubricSection, "panel_sheets" | "panel_assigned">): string | null {
  const sheets = section.panel_sheets ?? 0;
  if (sheets <= 0) return null;
  return `from ${sheets} ${sheets === 1 ? "sheet" : "sheets"}`;
}

/** What the section may say about its pass mark. The panel's points decide
 * it; a result saved before the panel took over reads from its own basis,
 * and automatic points give a suggestion at most. */
export function rubricResult(section: RubricSection): ResultWords {
  if (section.panel_state !== undefined && (section.panel_max_points ?? section.max_points ?? 0) > 0) {
    return PANEL_RESULT_WORDS[section.panel_state];
  }
  if (systemPoints(section).value === null || section.max_points === null) {
    return { short: "No points scale", long: "No points scale for the written paper, so no rating is shown.", icon: "neutral-circle" };
  }
  if (section.rating_basis === "recorded") {
    if (section.meets_pass_mark === true) return { short: "Met", long: "Pass mark met", icon: "check-circle" };
    if (section.meets_pass_mark === false) return { short: "Below", long: "Below pass mark", icon: "cross-circle" };
    const missing = Math.max(0, section.n_levelled - section.n_decided);
    return {
      short: "Not yet determined",
      long: missing > 0
        ? `Not yet determined: ${missing} of ${section.n_levelled} levelled criteria ${missing === 1 ? "has" : "have"} no recorded level`
        : "Not yet determined",
      icon: "clock",
    };
  }
  if (section.provisional_meets_pass_mark === true) {
    return { short: "Suggested: would meet", long: "Suggested only: would meet the pass mark once confirmed", icon: "info" };
  }
  if (section.provisional_meets_pass_mark === false) {
    return { short: "Suggested: would be below", long: "Suggested only: would be below the pass mark once confirmed", icon: "info" };
  }
  return { short: RESULT_AFTER_CONFIRMATION_SHORT, long: RESULT_AFTER_CONFIRMATION, icon: "clock" };
}
