// V-108 (D-038): what a rubric section may say about its pass mark. A result
// is stated only for recorded points; automatic points give a suggestion at
// most, and a partial sum states nothing.
import type { RubricSection } from "../api/types";
import type { SignalIconName } from "../ui/icons";
import { RESULT_AFTER_CONFIRMATION, RESULT_AFTER_CONFIRMATION_SHORT } from "../rubric/rubricCopy";

export const RUBRIC_POINTS_SEPARATION = "These are each rubric's own points. They are separate from the readiness band.";

interface ResultWords {
  short: string;
  long: string;
  icon: SignalIconName;
}

/** What the section may say about its pass mark. A result is stated only for
 * recorded points; automatic points give a suggestion at most. */
export function rubricResult(section: RubricSection): ResultWords {
  if (section.achieved_points === null || section.max_points === null) {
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
