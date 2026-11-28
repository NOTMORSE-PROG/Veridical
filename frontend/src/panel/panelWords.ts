// Words and chips the panel screens share (V-109, copy deck 7.11). A state is
// always an icon and a word, never a colour alone.
import type { PanelistOut, SheetState } from "../api/types";
import { NAME_HONORIFICS } from "../config/ui";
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

/** Initials of a name, leaving out titles such as "Prof." or "Dr." */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const isTitle = (word: string) => NAME_HONORIFICS.includes(word.replace(/[.,]/g, "").toLowerCase());
  const kept = words.filter((word, index) => !(isTitle(word) && words.slice(index + 1).some((rest) => !isTitle(rest))));
  return kept.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

/** Initials for several people at once, made unique: a second "AC" becomes
 * "AC2", so two dots on one strip are never mistaken for one person. */
export function uniqueInitials(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const base = initialsOf(name) || "?";
    const times = (seen.get(base) ?? 0) + 1;
    seen.set(base, times);
    return times === 1 ? base : `${base}${times}`;
  });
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

/** The invite link as this site serves it. The server builds the link from a
 * configured address that can fall back to a development host, while the
 * production site proxies the API under its own origin; only the path and
 * token are the server's to decide, so the origin comes from this page. */
export function inviteLinkForThisSite(serverUrl: string, origin: string = window.location.origin): string {
  let path: string;
  try {
    const parsed = new URL(serverUrl);
    path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    path = serverUrl.startsWith("/") ? serverUrl : `/${serverUrl}`;
  }
  return `${origin}${path}`;
}

/** Score sheet wording for a suggestion the system was not sure about. It is
 * shown for reference only: never pre-filled, never accepted in bulk. */
export const SHEET_COPY = {
  unsureTitle: "System suggestion, for reference",
  unsureChip: "Not sure",
  unsureLine: "The system was not sure about this level. Its suggestion is shown for reference.",
  unsureInjection: "The manuscript contains text addressed to an automated grader, so this suggestion may be affected by it.",
  unsureLevelTerm: "Level it leaned to",
  unsureOptionTag: "For reference",
  useSuggestion: "Use this suggestion",
} as const;
