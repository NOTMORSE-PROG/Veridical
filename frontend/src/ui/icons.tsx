// One small local icon set for the shell and the shared primitives: 1.75px
// stroke, rounded joins, currentColor. Every icon is decorative; the control
// that holds it carries the name.
import type { ReactNode } from "react";

export type SignalIconName =
  | "overview"
  | "manuscripts"
  | "rubrics"
  | "outcomes"
  | "panel"
  | "library"
  | "history"
  | "settings"
  | "sheets"
  | "menu"
  | "panel-collapse"
  | "panel-expand"
  | "flask"
  | "chevron-left"
  | "chevron-right"
  | "chevron-up"
  | "chevron-down"
  | "warning"
  | "gauge"
  | "check"
  | "minus"
  | "info"
  | "cross-circle"
  | "check-circle"
  | "neutral-circle"
  | "clock"
  | "more"
  | "location"
  | "pencil"
  | "lock"
  | "comment";

const PATHS: Record<SignalIconName, ReactNode> = {
  overview: <><rect x="3.5" y="3.5" width="7" height="8" rx="1" /><rect x="13.5" y="3.5" width="7" height="5" rx="1" /><rect x="13.5" y="11.5" width="7" height="9" rx="1" /><rect x="3.5" y="14.5" width="7" height="6" rx="1" /></>,
  manuscripts: <><path d="M6.5 3.5h8l4 4v13h-12z" /><path d="M14.5 3.5v4h4" /><path d="M9.5 12h6M9.5 15.5h6" /></>,
  rubrics: <><rect x="4.5" y="3.5" width="15" height="17" rx="1.5" /><path d="m7.75 8.5 1.25 1.25 2-2.25" /><path d="M13.5 8.75h3" /><path d="m7.75 14.25 1.25 1.25 2-2.25" /><path d="M13.5 14.5h3" /></>,
  outcomes: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><path d="M12 12h.01" /></>,
  panel: <><circle cx="8.5" cy="9" r="3" /><path d="M2.75 19.5c.5-3.25 2.75-5 5.75-5s5.25 1.75 5.75 5" /><circle cx="17" cy="8" r="2.25" /><path d="M16.5 13.25c2.5.25 4.25 1.75 4.75 4.5" /></>,
  library: <><path d="M5 4v16M9.5 4v16" /><path d="m13.5 5.25 4.5 14.5" /><path d="M3.5 20h17" /></>,
  history: <><path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" /><path d="M4.5 4.75v3.5H8" /><path d="M12 8v4.25l2.75 1.75" /></>,
  settings: <><path d="M4 7.5h9M17 7.5h3M4 16.5h3M11 16.5h9" /><circle cx="15" cy="7.5" r="2" /><circle cx="9" cy="16.5" r="2" /></>,
  sheets: <><rect x="4.5" y="3.5" width="15" height="17" rx="1.5" /><path d="M8 8.5h8M8 12h8M8 15.5h5" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  // A window with a side column; the chevron says which way the column goes.
  "panel-collapse": <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M9.5 4.5v15" /><path d="m16 9.5-2.5 2.5 2.5 2.5" /></>,
  "panel-expand": <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M9.5 4.5v15" /><path d="m13.5 9.5 2.5 2.5-2.5 2.5" /></>,
  flask: <><path d="M9 3.5h6" /><path d="M10 3.5v5.75L4.9 18.1a1.6 1.6 0 0 0 1.4 2.4h11.4a1.6 1.6 0 0 0 1.4-2.4L14 9.25V3.5" /><path d="M7.5 14.5h9" /></>,
  "chevron-left": <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />,
  "chevron-right": <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  "chevron-up": <path d="m5.5 14.5 6.5-6.5 6.5 6.5" />,
  "chevron-down": <path d="m5.5 9.5 6.5 6.5 6.5-6.5" />,
  warning: <><path d="M12 3.5 21.5 20H2.5L12 3.5Z" /><path d="M12 9.5v5" /><path d="M12 17.25h.01" /></>,
  gauge: <><path d="M4 16.5a8 8 0 1 1 16 0" /><path d="m12 16.5 3.5-5" /><path d="M12 16.5h.01" /></>,
  check: <path d="m5.5 12.5 4.25 4.25L18.5 7.5" />,
  minus: <path d="M6.5 12h11" />,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5" /><path d="M12 7.75h.01" /></>,
  "cross-circle": <><circle cx="12" cy="12" r="8.5" /><path d="m9 9 6 6M15 9l-6 6" /></>,
  "check-circle": <><circle cx="12" cy="12" r="8.5" /><path d="m8.25 12.5 2.5 2.5 5-5.5" /></>,
  "neutral-circle": <><circle cx="12" cy="12" r="8.5" /><path d="M8.5 12h7" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  more: <><path d="M6 12h.01" /><path d="M12 12h.01" /><path d="M18 12h.01" /></>,
  location: <><path d="M12 21s6.5-5.6 6.5-10.75a6.5 6.5 0 0 0-13 0C5.5 15.4 12 21 12 21Z" /><circle cx="12" cy="10.25" r="2.25" /></>,
  pencil: <><path d="m4.5 19.5 1-4 10-10 3 3-10 10z" /><path d="m13.5 7.5 3 3" /></>,
  comment: <path d="M5 5.5h14v10H11l-4 3.5v-3.5H5z" />,
  lock: <><rect x="5.5" y="10.5" width="13" height="9" rx="1.5" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
};

export function SignalIcon({ name, size = 20 }: { name: SignalIconName; size?: 14 | 16 | 20 | 24 }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="signal-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PATHS[name]}
    </svg>
  );
}
