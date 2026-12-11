import type { SignalIconName } from "../ui/icons";

export type SignalNavRole = "instructor" | "panelist";
export type SignalNavSectionId = "work" | "setup" | "records" | "account";

export interface SignalNavigationRoute {
  id: string;
  // The link's name everywhere. The collapsed rail shows only the icon and
  // puts these words in a tip beside it.
  label: string;
  description: string;
  to: string;
  icon: SignalIconName;
  section: SignalNavSectionId;
  roles: readonly SignalNavRole[];
  matches: (pathname: string) => boolean;
  // A count shown beside the label. The shell resolves it from live data.
  badge?: "needs_you";
}

export interface SignalNavigationSection {
  id: SignalNavSectionId;
  // Null for a group that needs no heading.
  label: string | null;
  // Pinned to the foot of the navigation, above the status block.
  pinned?: boolean;
}

// F8 review navigation protocol, shared by queue links and return controls.
export const REVIEW_DESK_RETURN = {
  pathname: "/dashboard",
  fallback: "/dashboard?queue=needs_review",
  pathParam: "desk_return",
  focusParam: "desk_focus",
  maxPathLength: 4096,
  actionPattern: /^review-desk-(?:primary|prior)-([1-9]\d*)$/,
  workflowPattern: /^\/(?:report\/[1-9]\d*(?:\/document)?|flags\/[1-9]\d*|checks\/[1-9]\d*)$/,
} as const;

/** Library source-reader context, independent of manuscript review routes. */
export const LIBRARY_RETURN = {
  pathname: "/library",
  pathParam: "library_return",
  originParam: "library_origin",
  modeParam: "library_compare",
  selectionParam: "library_selected",
  openMode: "open",
  closedMode: "closed",
  actionPrefix: "library-view-",
  sourcePattern: /^\/library\/([1-9]\d*)$/,
  maxPathLength: 4096,
  maxContextLength: 16384,
  maxProgramLength: 50,
  selectionLimit: 2,
  queryKeys: ["q", "program", "page"],
} as const;

/** F8.10: private history can return only to the same review. */
export const AUDIT_RETURN = {
  pathParam: "review_return",
  maxPathLength: REVIEW_DESK_RETURN.maxPathLength,
  actionPrefix: "report-audit-",
  routePattern: /^\/report\/([1-9]\d*)(?:\/document)?$/,
  criterionHashPattern: /^#criterion-record-([1-9]\d*)-([1-9]\d*)$/,
  hashes: ["#review-criteria", "#escalated-heading", "#integrity-signals", "#criteria-results-heading", "#final-decision"],
  positiveParams: ["finding", "flag", "match", "lead_page", "lead_return", "flags_visible", "lead_visible"],
  deskQueues: {
    needs_review: "needs_attention", checking: "checking", ready_to_decide: "checked",
    complete: "decided", not_checked: "not_checked",
  },
  deskSorts: ["newest", "oldest", "group_asc", "needs_review_desc"],
  enums: {
    view: ["decision", "queue", "matches", "finding"], step: ["criteria", "findings", "grades", "decision"],
    pane: ["review", "analysis", "manuscript"],
    reading: ["full"], panel: ["explore"], ref: ["1"], quote: ["1"],
    lead_view: ["all", "open", "resolved"], flags_view: ["all", "high", "med", "low", "open", "resolved"],
  },
} as const;

/**
 * Stable workspace destinations. The side navigation lists places an
 * instructor can predictably return to; the progress of one manuscript
 * belongs to the process stepper, and views of one thing to tabs.
 *
 * The shell renders whatever is listed here, in this order, grouped by
 * section. A new destination is a new entry, not a change to the shell.
 */
export const SIGNAL_NAVIGATION_SECTIONS: readonly SignalNavigationSection[] = [
  { id: "work", label: null },
  { id: "setup", label: "Set up" },
  { id: "records", label: "Records" },
  { id: "account", label: null, pinned: true },
] as const;

export const SIGNAL_NAVIGATION: readonly SignalNavigationRoute[] = [
  {
    id: "overview",
    label: "Overview",
    description: "The state of all work at a glance",
    to: "/overview",
    icon: "overview",
    section: "work",
    roles: ["instructor"],
    matches: (path) => path === "/overview",
  },
  {
    id: "manuscripts",
    label: "Manuscripts",
    description: "Manuscripts and work that need attention",
    to: "/dashboard",
    icon: "manuscripts",
    section: "work",
    roles: ["instructor"],
    badge: "needs_you",
    matches: (path) =>
      path === "/dashboard" ||
      path.startsWith("/checks/") ||
      path.startsWith("/report/") ||
      path.startsWith("/flags/") ||
      path.startsWith("/panel/checks/"),
  },
  {
    id: "rubrics",
    label: "Rubrics",
    description: "Rubrics and their review criteria",
    to: "/rubric",
    icon: "rubrics",
    section: "setup",
    roles: ["instructor"],
    matches: (path) => path.startsWith("/rubric"),
  },
  {
    id: "outcomes",
    label: "Student Outcomes",
    description: "Outcome sets that rubric criteria are tagged with",
    to: "/outcomes",
    icon: "outcomes",
    section: "setup",
    roles: ["instructor"],
    matches: (path) => path === "/outcomes",
  },
  {
    id: "panel",
    label: "Panel",
    description: "Panelists, the groups they score, and their score sheets",
    to: "/panel",
    icon: "panel",
    section: "setup",
    roles: ["instructor"],
    matches: (path) => path === "/panel",
  },
  {
    id: "library",
    label: "Library",
    description: "Manuscripts that originality checks compare against",
    to: "/library",
    icon: "library",
    section: "records",
    roles: ["instructor"],
    matches: (path) => path.startsWith("/library"),
  },
  {
    id: "history",
    label: "History",
    description: "What VERIDICAL and you did, and the files it keeps",
    to: "/audit",
    icon: "history",
    section: "records",
    roles: ["instructor"],
    matches: (path) => path === "/audit" || path === "/stored-files",
  },
  {
    id: "settings",
    label: "Settings",
    description: "Account and review configuration",
    to: "/settings",
    icon: "settings",
    section: "account",
    roles: ["instructor"],
    matches: (path) => path === "/settings",
  },
  {
    id: "my-sheets",
    label: "My manuscripts",
    description: "Manuscripts the instructor assigned to you",
    to: "/my-sheets",
    icon: "sheets",
    section: "work",
    roles: ["panelist"],
    matches: (path) => path === "/my-sheets" || path.startsWith("/my-sheets/"),
  },
] as const;

/** Where the brand link and a fresh sign-in land, per role. */
export const SIGNAL_NAVIGATION_HOME: Readonly<Record<SignalNavRole, { to: string; label: string }>> = {
  instructor: { to: "/overview", label: "Overview" },
  panelist: { to: "/my-sheets", label: "My manuscripts" },
};

/** Where a signed-in instructor lands when nothing more specific was asked for. */
export const SIGNED_IN_HOME = "/overview";

/** A panelist's only destination, and where they land after signing in. */
export const PANELIST_HOME = "/my-sheets";

/** The role an account works in. A server that predates roles sends none,
 * and every account it knows is an instructor. */
export function accountRole(account: { role?: SignalNavRole } | null | undefined): SignalNavRole {
  return account?.role === "panelist" ? "panelist" : "instructor";
}

/** One manuscript's desk. `tab` opens it on that tab (the chair's "result",
 * for one). */
export function panelistDeskPath(checkRunId: number, tab?: string): string {
  return `${PANELIST_HOME}/${checkRunId}${tab ? `?tab=${encodeURIComponent(tab)}` : ""}`;
}

/** Paths a panelist may open. Everything else signed-in is instructor work. */
export function isPanelistPath(pathname: string): boolean {
  return pathname === PANELIST_HOME || pathname.startsWith(`${PANELIST_HOME}/`);
}

/** The two pages behind the single History destination. */
export const HISTORY_SECTIONS = [
  { id: "activity", label: "Activity log", to: "/audit" },
  { id: "stored-files", label: "Stored files", to: "/stored-files" },
] as const;

/**
 * Routes whose working area needs the width: the navigation is a rail there
 * unless the instructor expands it for that visit.
 */
export const SIGNAL_WORKBENCH_ROUTES: readonly RegExp[] = [
  /^\/report\/[^/]+\/document$/,
  /^\/rubric\/[^/]+\/review$/,
  /^\/library\/compare$/,
  /^\/library\/[1-9]\d*$/,
  /^\/flags\/[^/]+$/,
  /^\/my-sheets\/[^/]+$/,
];

export function isWorkbenchRoute(pathname: string): boolean {
  return SIGNAL_WORKBENCH_ROUTES.some((pattern) => pattern.test(pathname));
}

/** The largest count a navigation badge prints; anything above reads "99+". */
export const SIGNAL_NAVIGATION_BADGE_MAX = 99;

/** Remembers that the instructor collapsed the navigation ("1" or absent). */
export const SIGNAL_NAVIGATION_COLLAPSED_KEY = "veridical.nav.collapsed";
