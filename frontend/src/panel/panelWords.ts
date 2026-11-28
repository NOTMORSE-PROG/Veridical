// Words and chips the panel screens share (V-109, copy deck 7.11). A state is
// always an icon and a word, never a colour alone.
import type { PanelistOut, SheetState } from "../api/types";
import { formatDate } from "../domain/localDate";
import type { SignalIconName } from "../ui/icons";
import type { StatusChipTone } from "../ui/StatusChip";

export const SHEET_STATE_WORD: Record<SheetState, string> = {
  not_started: "Not started",
  draft: "Started",
  submitted: "Submitted",
  reopened: "Reopened",
};

export function sheetStateLine(state: SheetState | undefined): string {
  return `Sheet: ${SHEET_STATE_WORD[state ?? "not_started"]}`;
}

interface InviteLook {
  tone: StatusChipTone;
  icon: SignalIconName;
  word: string;
  detail: string | null;
}

/** The account's invite state as the instructor reads it. A switched-off
 * account outranks its link: it cannot sign in whatever the link says. */
export function inviteLook(panelist: PanelistOut): InviteLook {
  if (panelist.deactivated_at) return { tone: "neutral", icon: "minus", word: "Deactivated", detail: "Cannot sign in" };
  switch (panelist.invite_state) {
    case "pending":
      return {
        tone: "info", icon: "clock", word: "Pending",
        detail: panelist.invite_expires_at ? `Link works until ${formatDate(panelist.invite_expires_at)}` : null,
      };
    case "accepted":
      return { tone: "success", icon: "check-circle", word: "Accepted", detail: null };
    case "expired":
      return {
        tone: "warning", icon: "warning", word: "Expired",
        detail: panelist.invite_expires_at ? `Expired ${formatDate(panelist.invite_expires_at)}` : null,
      };
    case "revoked":
      return { tone: "neutral", icon: "neutral-circle", word: "Revoked", detail: "The link no longer works" };
  }
}

export function initialsOf(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

/** Points print as the rubric writes them: whole numbers stay whole. */
export function points(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** The points a section needs to meet its pass mark. The pass mark is out
 * of 100 of the section's points, compared the way the server compares it. */
export function pointsNeeded(passMark: number, maxPoints: number): number {
  return Math.round(((passMark * maxPoints) / 100) * 100) / 100;
}

export function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}
