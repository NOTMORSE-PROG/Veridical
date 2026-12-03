// What a score sheet row and the whole sheet say about themselves (V-109,
// spec 4.14). Kept apart from the screen so the rules can be read and
// tested on their own. The panelist confirms every row: a pre-filled
// suggestion counts only once they keep it, change it, or accept all.
// A suggestion the system was unsure of is shown for reference only: the
// row starts empty, accept-all leaves it alone and no reason is asked for.
import type { PanelSheetOut, SheetEntryOut } from "../api/types";

/** A suggestion the system decided itself: pre-filled, accepted in bulk, and
 * the one a changed level needs a reason against. Rows from a server that
 * predates the strength field read as decided, as the server stores them. */
export function hasDecidedSuggestion(entry: SheetEntryOut): boolean {
  return entry.ai_level_name !== null && entry.ai_confidence !== "unsure";
}

/** A level the system proposed but was not sure about, shown for reference. */
export function hasUnsureSuggestion(entry: SheetEntryOut): boolean {
  return entry.ai_level_name !== null && entry.ai_confidence === "unsure";
}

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
  | "used" // the panelist chose the level the system was unsure of
  | "scored"; // a level the panelist chose on a row with no decided suggestion

export function rowState(entry: SheetEntryOut, pending?: PendingChange): RowState {
  if (pending) return "changing";
  if (entry.level_name === null) return "empty";
  if (hasUnsureSuggestion(entry)) return entry.level_name === entry.ai_level_name ? "used" : "scored";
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
  // Empty paper rows with a suggestion the system was unsure of; accept-all
  // leaves them for the panelist.
  unsureOpen: number;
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
    acceptable: entries.filter((entry) => entry.scope === "paper" && hasDecidedSuggestion(entry) && !entry.confirmed).length,
    unsureOpen: empty.filter((entry) => entry.scope === "paper" && hasUnsureSuggestion(entry)).length,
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

function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/**
 * Every reason the sheet cannot be submitted yet, each with how many rows it
 * covers and the first of them, so nothing that still needs the panelist is
 * hidden behind another reason. Empty paper rows, unconfirmed suggestions
 * and empty presentation rows are named separately.
 */
export function blockingReasons(sheet: PanelSheetOut, pending: ReadonlyMap<number, PendingChange>, unsaved: boolean): BlockingReason[] {
  const progress = sheetProgress(sheet, pending);
  if (progress.total === 0) return [{ text: "This score sheet has no criteria with levels to score.", criterionId: null }];
  const reasons: BlockingReason[] = [];
  if (unsaved) reasons.push({ text: "Some changes are not saved yet.", criterionId: null });
  if (progress.needReason > 0) {
    reasons.push({
      text: `${count(progress.needReason, "changed level needs", "changed levels need")} a reason.`,
      criterionId: firstWhere(sheet, (entry) => pending.has(entry.criterion_id)),
    });
  }
  if (progress.otherEmpty > 0) {
    reasons.push({
      text: `${count(progress.otherEmpty, "paper criterion still needs", "paper criteria still need")} your score.`,
      criterionId: firstWhere(sheet, (entry) => entry.scope !== "presentation" && entry.level_name === null && !pending.has(entry.criterion_id)),
    });
  }
  if (progress.unconfirmed > 0) {
    reasons.push({
      text: `${count(progress.unconfirmed, "suggestion is", "suggestions are")} not confirmed yet.`,
      criterionId: firstWhere(sheet, (entry) => entry.level_name !== null && !entry.confirmed && !pending.has(entry.criterion_id)),
    });
  }
  if (progress.presentationEmpty > 0) {
    reasons.push({
      text: `${count(progress.presentationEmpty, "presentation criterion still needs", "presentation criteria still need")} a score.`,
      criterionId: firstWhere(sheet, (entry) => entry.scope === "presentation" && entry.level_name === null && !pending.has(entry.criterion_id)),
    });
  }
  return reasons;
}

/** The first reason that applies, or null when the sheet can be submitted. */
export function blockingReason(sheet: PanelSheetOut, pending: ReadonlyMap<number, PendingChange>, unsaved: boolean): BlockingReason | null {
  return blockingReasons(sheet, pending, unsaved)[0] ?? null;
}

/** The panelist's own points in a section: only rows they confirmed. A
 * pre-filled suggestion is not theirs until they keep it. */
export function confirmedPoints(entries: readonly SheetEntryOut[], pending: ReadonlyMap<number, PendingChange>): number {
  return entries.reduce((sum, entry) => sum + (entry.confirmed && entry.points !== null && !pending.has(entry.criterion_id) ? entry.points : 0), 0);
}

export interface SubmitCounts {
  // Paper rows whose level is the suggested one, whether the system was sure
  // of it or the panelist took it with "Use this suggestion".
  accepted: number;
  // Of those, the ones the system was not sure about.
  acceptedUnsure: number;
  // Paper rows with a suggestion where the panelist chose another level.
  changed: number;
  // Paper rows with no suggestion at all.
  chosen: number;
  presentation: number;
}

/** The counts the submit dialog states. Every paper row with a level lands
 * in exactly one of accepted, changed or chosen, so the three add up to the
 * paper rows scored. Taking a suggestion the system was unsure of is still
 * taking the suggestion, and is counted as accepted with a note. */
export function submitSummary(sheet: PanelSheetOut): SubmitCounts {
  const entries = sheet.sections.flatMap((section) => section.entries);
  const paper = entries.filter((entry) => entry.scope !== "presentation" && entry.level_name !== null);
  const accepted = paper.filter((entry) => entry.ai_level_name !== null && entry.level_name === entry.ai_level_name);
  return {
    accepted: accepted.length,
    acceptedUnsure: accepted.filter(hasUnsureSuggestion).length,
    changed: paper.filter((entry) => entry.ai_level_name !== null && entry.level_name !== entry.ai_level_name).length,
    chosen: paper.filter((entry) => entry.ai_level_name === null).length,
    presentation: entries.filter((entry) => entry.scope === "presentation" && entry.level_name !== null).length,
  };
}

/** The submit dialog's lines, one per kind of row that is present. Accepted
 * and changed are always said, so a zero is visible rather than missing. */
export function submitSummaryLines(counts: SubmitCounts): string[] {
  const lines = [
    `${count(counts.accepted, "suggestion", "suggestions")} accepted${counts.acceptedUnsure > 0
      ? ` (${counts.acceptedUnsure === counts.accepted && counts.accepted === 1 ? "the system was" : `${counts.acceptedUnsure} where the system was`} not sure)`
      : ""}`,
    `${count(counts.changed, "level", "levels")} you chose instead of the suggestion`,
  ];
  if (counts.chosen > 0) lines.push(`${count(counts.chosen, "level", "levels")} you chose where there was no suggestion`);
  if (counts.presentation > 0) lines.push(`${count(counts.presentation, "presentation criterion", "presentation criteria")} scored`);
  return lines;
}

/** The progress sentence at the top of the sheet: how many are scored, then
 * each kind of row that still needs the panelist. */
export function progressSentence(progress: SheetProgress): string {
  if (progress.allPresentation) {
    return `All ${progress.total} criteria are presentation criteria. ${progress.scored} of ${progress.total} scored.`;
  }
  const parts = [`${progress.scored} of ${progress.total} scored.`];
  if (progress.otherEmpty > 0) parts.push(`${count(progress.otherEmpty, "paper criterion needs", "paper criteria need")} your score.`);
  if (progress.unconfirmed > 0) parts.push(`${count(progress.unconfirmed, "suggestion is", "suggestions are")} not confirmed yet.`);
  if (progress.presentationEmpty > 0) parts.push(`${count(progress.presentationEmpty, "presentation criterion needs", "presentation criteria need")} your score.`);
  return parts.join(" ");
}

/** The row's own words for where it stands. A confirmed row starts with the
 * same word as its chip, so the chip and the line never seem to disagree. */
export function rowStateLine(entry: SheetEntryOut, state: RowState, pending?: PendingChange): string {
  switch (state) {
    case "suggested": return "To confirm: the suggested level is filled in, but not confirmed by you yet.";
    case "kept": return "Confirmed: you kept the suggested level.";
    case "changed": return `Confirmed: you changed this from ${entry.ai_level_name} to ${entry.level_name}.`;
    case "changing": return `You are changing this from ${entry.ai_level_name} to ${pending?.level}. Give a reason, then save it.`;
    case "empty": return "Not scored: choose a level.";
    case "used": return "Confirmed: you used the suggestion.";
    case "scored": return "Confirmed: you chose this level.";
  }
}

/** Said in the accept-all confirmation: rows whose suggestion the system was
 * unsure of are left for the panelist to choose. */
export function unsureLeftOut(n: number): string {
  return n === 1
    ? "The 1 criterion where the system was not sure is not included; choose that level yourself."
    : `The ${n} criteria where the system was not sure are not included; choose those levels yourself.`;
}
