// How a finding's shared state and history read to the instructor (D-043).
// The panel acts on findings; the instructor reads who did what.
import type { FindingHistoryAction, FindingHistoryItemOut, FlagOut } from "../api/types";

export const FINDING_STATE_COPY = {
  heading: "Where this finding stands",
  historyHeading: "History",
  noHistory: "Nobody has acted on this finding yet.",
  readOnlyNote: "The panel members review findings. You can read what they did and their notes here.",
  loading: "Loading the history.",
  loadFailed: "The history could not be loaded.",
  noNote: "No note was written.",
  notesHeading: "Notes to the panel",
} as const;

const NOTE_ACTION_WORDS: Record<string, string> = {
  dismissed: "dismissed it",
  confirmed: "confirmed it",
  source_confirmed: "confirmed the source",
  restored: "kept it open",
  values_corrected: "corrected the values",
  reopened: "reopened it",
};

/** Who wrote a note and what they were doing: "Ana" or "Cora, kept it open". */
export function noteByline(author: string, action?: string): string {
  const words = action ? NOTE_ACTION_WORDS[action] : undefined;
  return words ? `${author}, ${words}` : author;
}

export const FINDING_ACTION_WORDS: Record<FindingHistoryAction, string> = {
  dismissed: "dismissed this finding",
  confirmed: "confirmed this finding",
  source_confirmed: "confirmed the cited source",
  reopened: "reopened this finding after a corrected value",
  values_corrected: "corrected the values it rests on",
  annotated: "added a note",
  restored: "restored this finding",
};

// An action this screen has no words for still reads as plain text.
const UNKNOWN_ACTION_WORDS = "acted on this finding";

export type FindingStateKey = "open" | "dismissed" | "confirmed";

/** The state the finding is in now, from the finding itself. */
export function findingState(flag: Pick<FlagOut, "overridden" | "finding_confirmed">): FindingStateKey {
  if (flag.overridden) return "dismissed";
  return flag.finding_confirmed ? "confirmed" : "open";
}

export const FINDING_STATE_LABEL: Record<FindingStateKey, string> = {
  open: "Open",
  dismissed: "Dismissed",
  confirmed: "Confirmed",
};

/** "Maria Cruz (panel member) dismissed this finding", or the instructor's earlier action. */
export function historyLine(item: FindingHistoryItemOut): string {
  const name = item.actor_name?.trim() || "Someone";
  const who = item.actor_role === "panelist" ? `${name} (panel member)` : `${name} (instructor, earlier)`;
  return `${who} ${FINDING_ACTION_WORDS[item.action] ?? UNKNOWN_ACTION_WORDS}`;
}
