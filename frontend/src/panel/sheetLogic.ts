// What a score sheet row and the whole sheet say about themselves (V-109,
// spec 4.14). Kept apart from the screen so the rules can be read and
// tested on their own. The panelist confirms every row: a pre-filled
// suggestion counts only once they keep it, change it, or accept all.
import type { PanelSheetOut, SheetEntryOut } from "../api/types";

/** A changed level waiting for its reason. Not on the server yet. */
export interface PendingChange {
  level: string;
  reason: string;
}

export type RowState =
  | "suggested" // pre-filled with the AI suggestion, not confirmed yet
  | "kept" // the panelist kept the suggested level
  | "changed" // the panelist chose another level and gave a reason
  | "changing" // another level chosen here, its reason not saved yet
  | "empty" // no level yet (presentation rows, and rows with no suggestion)
  | "scored"; // a level the panelist chose on a row with no suggestion

export function rowState(entry: SheetEntryOut, pending?: PendingChange): RowState {
  if (pending) return "changing";
  if (entry.level_name === null) return "empty";
  if (entry.ai_level_name === null) return "scored";
  if (entry.level_name !== entry.ai_level_name) return "changed";
  return entry.confirmed ? "kept" : "suggested";
}

export interface SheetProgress {
  total: number;
  // Rows with a level the panelist confirmed.
  scored: number;
  presentationEmpty: number;
  otherEmpty: number;
  unconfirmed: number;
  needReason: number;
  // Paper rows accept-all would confirm.
  acceptable: number;
  allPresentation: boolean;
}

export function sheetProgress(sheet: PanelSheetOut, pending: ReadonlyMap<number, PendingChange>): SheetProgress {
  const entries = sheet.sections.flatMap((section) => section.entries);
  const empty = entries.filter((entry) => entry.level_name === null && !pending.has(entry.criterion_id));
  return {
    total: entries.length,
    scored: entries.filter((entry) => entry.level_name !== null && entry.confirmed && !pending.has(entry.criterion_id)).length,
    presentationEmpty: empty.filter((entry) => entry.scope === "presentation").length,
    otherEmpty: empty.filter((entry) => entry.scope !== "presentation").length,
    unconfirmed: entries.filter((entry) => entry.level_name !== null && !entry.confirmed && !pending.has(entry.criterion_id)).length,
    needReason: pending.size,
    acceptable: entries.filter((entry) => entry.scope === "paper" && entry.ai_level_name !== null && !entry.confirmed).length,
    allPresentation: entries.length > 0 && entries.every((entry) => entry.scope === "presentation"),
  };
}

export interface BlockingReason {
  text: string;
  // The first row that blocks, to scroll to and focus.
  criterionId: number | null;
}

function firstWhere(sheet: PanelSheetOut, test: (entry: SheetEntryOut) => boolean): number | null {
  for (const section of sheet.sections) {
    const found = section.entries.find(test);
    if (found) return found.criterion_id;
  }
  return null;
}

/** Why the sheet cannot be submitted yet: the first reason that applies. */
export function blockingReason(sheet: PanelSheetOut, pending: ReadonlyMap<number, PendingChange>, unsaved: boolean): BlockingReason | null {
  const progress = sheetProgress(sheet, pending);
  if (progress.total === 0) return { text: "This score sheet has no criteria with levels to score.", criterionId: null };
  if (unsaved) return { text: "Some changes are not saved yet.", criterionId: null };
  if (progress.needReason > 0) {
    return {
      text: progress.needReason === 1 ? "1 changed level needs a reason." : `${progress.needReason} changed levels need a reason.`,
      criterionId: firstWhere(sheet, (entry) => pending.has(entry.criterion_id)),
    };
  }
  if (progress.presentationEmpty > 0) {
    return {
      text: progress.presentationEmpty === 1 ? "1 presentation criterion still needs a score." : `${progress.presentationEmpty} presentation criteria still need a score.`,
      criterionId: firstWhere(sheet, (entry) => entry.scope === "presentation" && entry.level_name === null),
    };
  }
  if (progress.otherEmpty > 0) {
    return {
      text: progress.otherEmpty === 1 ? "1 criterion still needs a score." : `${progress.otherEmpty} criteria still need a score.`,
      criterionId: firstWhere(sheet, (entry) => entry.level_name === null),
    };
  }
  if (progress.unconfirmed > 0) {
    return {
      text: progress.unconfirmed === 1 ? "1 suggestion is not confirmed yet." : `${progress.unconfirmed} suggestions are not confirmed yet.`,
      criterionId: firstWhere(sheet, (entry) => entry.level_name !== null && !entry.confirmed),
    };
  }
  return null;
}

/** The counts the submit dialog states. */
export function submitSummary(sheet: PanelSheetOut): { kept: number; changed: number; presentation: number } {
  const entries = sheet.sections.flatMap((section) => section.entries);
  return {
    kept: entries.filter((entry) => entry.ai_level_name !== null && entry.level_name === entry.ai_level_name).length,
    changed: entries.filter((entry) => entry.ai_level_name !== null && entry.level_name !== null && entry.level_name !== entry.ai_level_name).length,
    presentation: entries.filter((entry) => entry.scope === "presentation" && entry.level_name !== null).length,
  };
}

/** The progress sentence at the top of the sheet. */
export function progressSentence(progress: SheetProgress): string {
  if (progress.allPresentation) {
    return `All ${progress.total} criteria are presentation criteria. ${progress.scored} of ${progress.total} scored.`;
  }
  const base = `${progress.scored} of ${progress.total} scored.`;
  if (progress.presentationEmpty === 0) return base;
  return `${base} ${progress.presentationEmpty === 1 ? "1 presentation criterion needs" : `${progress.presentationEmpty} presentation criteria need`} your score.`;
}

/** The row's own words for where it stands. */
export function rowStateLine(entry: SheetEntryOut, state: RowState, pending?: PendingChange): string {
  switch (state) {
    case "suggested": return "Suggested level. Not confirmed by you yet.";
    case "kept": return "You kept the suggested level.";
    case "changed": return `You changed this from ${entry.ai_level_name} to ${entry.level_name}.`;
    case "changing": return `You are changing this from ${entry.ai_level_name} to ${pending?.level}. Give a reason, then save it.`;
    case "empty": return "Needs your score.";
    case "scored": return "You scored this.";
  }
}
