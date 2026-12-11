import { ApiError } from "../api/client";
// Words and small rules the panelist desk shares (V-116). A state is always
// an icon and a word, never a colour alone, and a finding is described as a
// possible inconsistency, never as something a student did.
import { passMarkText } from "../rubric/rubricFacts";
import { points, pointsNeeded } from "../panel/panelWords";
import type { Decision, PanelistFlagOut, PanelistNoteRules, PanelPassState } from "../api/types";
import type { SignalIconName } from "../ui/icons";
import type { StatusChipTone } from "../ui/StatusChip";

export interface StateLook {
  tone: StatusChipTone;
  icon: SignalIconName;
  word: string;
}

/** The finding's one shared state. A finding nobody has acted on is open. */
export function findingState(flag: Pick<PanelistFlagOut, "overridden" | "finding_confirmed" | "confirmed_citation_source" | "last_action">): StateLook {
  if (flag.confirmed_citation_source) return { tone: "success", icon: "check-circle", word: "Source confirmed" };
  if (flag.finding_confirmed) return { tone: "info", icon: "check-circle", word: "Confirmed as an issue" };
  if (flag.overridden) return { tone: "neutral", icon: "minus", word: "Dismissed" };
  if (flag.last_action === "reopened" || flag.last_action === "values_corrected") return { tone: "warning", icon: "clock", word: "Open again" };
  return { tone: "warning", icon: "clock", word: "Open" };
}

/** Whether the panel has settled the finding either way. */
export function findingIsSettled(flag: Pick<PanelistFlagOut, "overridden" | "finding_confirmed">): boolean {
  return Boolean(flag.overridden || flag.finding_confirmed);
}

const ACTION_VERB: Record<NonNullable<PanelistFlagOut["last_action"]>, string> = {
  dismissed: "Dismissed",
  confirmed: "Confirmed",
  source_confirmed: "Source confirmed",
  reopened: "Reopened",
  values_corrected: "Values rechecked",
  annotated: "Note added",
};

export function actionVerb(action: NonNullable<PanelistFlagOut["last_action"]>): string {
  return ACTION_VERB[action];
}

export const PASS_STATE_LOOK: Record<PanelPassState, StateLook> = {
  met: { tone: "success", icon: "check-circle", word: "Meets the pass mark" },
  below: { tone: "warning", icon: "warning", word: "Below the pass mark" },
  waiting: { tone: "neutral", icon: "clock", word: "Waiting for the panel" },
};

/** The refusal the server sends once the chair has recorded the result. */
export const RESULT_RECORDED_CODE = "panel_result_recorded";

/** The system's own points are a suggestion under every basis but a grade an
 * instructor recorded before the panel took over. */
export function isSystemSuggestion(basis: string | null | undefined): boolean {
  return basis === "automatic" || basis === "panel" || basis === "waiting";
}

/** What a refused write says. A recorded result gets the server's own plain
 * sentence; anything else is named without exposing a technical message. */
export function writeRefusal(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Nothing was saved. Try again.";
}

/** The results that overrule the system's own reading. Recording one of them
 * needs a written reason, so the record says why the panel disagreed. Mirrors
 * the server's rule; the server stays the one that enforces it. */
const NEEDS_REASON: Readonly<Record<string, readonly string[]>> = {
  approved: ["not_ready", "conditionally_ready", "needs_review"],
  rejected: ["ready", "needs_review"],
};

export interface NoteRule {
  required: boolean;
  /** Why, in a sentence, when it is required. */
  reason: string | null;
}

type Sections = readonly { panel_state?: PanelPassState | null }[];

/** Where the panel's own points stand against the pass marks: below if any
 * rubric is below, met only when every rubric is met, otherwise unknown. */
function panelStanding(sections: Sections): "met" | "below" | null {
  const states = sections.map((section) => section.panel_state ?? "waiting");
  if (states.includes("below")) return "below";
  return states.length > 0 && states.every((state) => state === "met") ? "met" : null;
}

/** Whether the note is required for a chosen result, and the shortest note
 * the server accepts. The server states both; until it does (an older
 * answer), the same rule is read from the system's reading and the panel's
 * pass-mark standing. */
export function noteRule(
  decision: string,
  view: { status?: string | null; rubric_sections?: Sections },
  rules?: PanelistNoteRules | null,
): NoteRule & { minLength: number | null } {
  const stated = rules?.by_decision?.[decision as Decision];
  if (stated) return { required: stated.note_required, reason: stated.reason ?? null, minLength: rules?.min_length ?? null };
  const reasons: string[] = [];
  if (view.status && NEEDS_REASON[decision]?.includes(view.status)) reasons.push("it differs from the system's reading");
  const standing = panelStanding(view.rubric_sections ?? []);
  if (decision === "approved" && standing === "below") reasons.push("the panel's points are below the pass mark");
  if (decision === "rejected" && standing === "met") reasons.push("the panel's points meet the pass mark");
  return reasons.length > 0
    ? { required: true, reason: `Required because ${reasons.join(" and ")}.`, minLength: null }
    : { required: false, reason: null, minLength: null };
}

/** "Pass mark: 15 of 20 points": the pass mark in the rubric's own points,
 * which is how the sheets are scored. The 0 to 100 form is the fallback for a
 * rubric with no points. */
export function passMarkInPoints(passMark: number, maxPoints: number | null | undefined): string {
  if (!maxPoints || maxPoints <= 0) return passMarkText(passMark, maxPoints);
  return `Pass mark: ${points(pointsNeeded(passMark, maxPoints))} of ${points(maxPoints)} points`;
}
