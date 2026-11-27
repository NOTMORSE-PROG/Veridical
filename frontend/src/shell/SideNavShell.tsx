// Signed-in shell: a side navigation of places, then the page. The
// navigation is a full column on a wide window, a labelled rail where the
// working area needs the width, and a drawer behind "Menu" when the window
// is too narrow for a side column (a zoomed or very narrow desktop window).
// What it lists comes from config/signalRoutes.ts; nothing here names a
// destination.
import { type FocusEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import type { QuotaStatus } from "../api/types";
import { useQuota } from "../api/useQuota";
import { useLogout, useMe } from "../auth/useAuth";
import {
  isWorkbenchRoute,
  SIGNAL_NAVIGATION,
  SIGNAL_NAVIGATION_COLLAPSED_KEY,
  SIGNAL_NAVIGATION_HOME,
  SIGNAL_NAVIGATION_SECTIONS,
  type SignalNavigationRoute,
  type SignalNavRole,
} from "../config/signalRoutes";
import { useDashboardStats } from "../dashboard/useDashboard";
import { CoachMark } from "../onboarding/CoachMark";
import { TourProvider, useTour } from "../onboarding/TourContext";
import { Dialog } from "../ui/Dialog";
import { SignalIcon } from "../ui/icons";
import { MeterBar } from "../ui/MeterBar";
import { SignalMark, SignalWordmark } from "../ui/SignalMark";
import { CountBadge } from "../ui/StatusChip";
import { cx } from "../ui/cx";
import { useMediaQuery } from "../ui/useMediaQuery";
import { BackgroundUploadsProvider } from "../upload/BackgroundUploads";

export type SideNavMode = "expanded" | "rail" | "drawer";

const ROLE_LABEL: Record<SignalNavRole, string> = { instructor: "Instructor", panelist: "Panelist" };

const SHELL_COPY = {
  navigation: "Primary navigation",
  collapse: "Collapse navigation",
  expand: "Expand navigation",
  menu: "Menu",
  closeMenu: "Close menu",
  testMode: "Test mode",
  testModeDetail: "AI responses are fixtures.",
  testModeShort: "Test",
  quotaLabel: "AI requests today",
  quotaShort: "AI",
  budgetReached: "No AI requests left today",
  needsYou: (count: number) => count === 1 ? "1 needs you" : `${count.toLocaleString()} need you`,
} as const;

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIGNAL_NAVIGATION_COLLAPSED_KEY) === "1";
  } catch {
    // Storage can be unavailable (private mode, blocked). The navigation
    // then simply starts expanded.
    return false;
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    if (collapsed) window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    else window.localStorage.removeItem(SIGNAL_NAVIGATION_COLLAPSED_KEY);
  } catch {
    // The choice still applies for this visit.
  }
}

interface Capacity {
  // What a person reads in the status block.
  text: string;
  // The full sentence for assistive technology, where the short text alone
  // would overstate what is known.
  sentence?: string;
  // Present only when a real proportion can be drawn.
  meter?: { value: number; max: number };
  reached?: boolean;
  tooltip?: string;
}

// The local budget is a record of requests this workspace made. It never
// claims that the provider will accept the next one.
function capacity(quota: QuotaStatus | undefined, isPending: boolean, isError: boolean): Capacity {
  if (isPending) return { text: "Loading local AI budget..." };
  if (isError || !quota) return { text: "Local AI budget unavailable" };
  if (quota.key_state === "unavailable") {
    return { text: "AI setup unavailable", sentence: "AI setup unavailable. Saved local budget records are available in Settings." };
  }
  if (quota.key_state !== "configured") {
    return { text: "AI setup status unknown", sentence: "AI setup status unknown. Local budget records do not establish whether AI requests can run." };
  }
  if (!Number.isFinite(quota.calls_remaining)) return { text: "Local AI budget unavailable" };
  const remaining = Math.max(0, quota.calls_remaining);
  const limit = Number.isFinite(quota.daily_limit) && quota.daily_limit > 0 ? quota.daily_limit : undefined;
  const sentence = `Local AI request budget: ${remaining} remaining. AI configuration was found. Provider access and allowance have not been verified here.`;
  if (remaining === 0) return { text: SHELL_COPY.budgetReached, sentence, reached: true, meter: limit ? { value: 0, max: limit } : undefined };
  return {
    text: limit ? `${remaining.toLocaleString()} of ${limit.toLocaleString()} left` : `${remaining.toLocaleString()} left`,
    sentence,
    meter: limit ? { value: remaining, max: limit } : undefined,
    tooltip: limit
      ? `${remaining.toLocaleString()} of ${limit.toLocaleString()} AI requests left today`
      : `${remaining.toLocaleString()} AI requests left today`,
  };
}

function TestModeChip({ variant }: { variant: "full" | "rail" | "bar" }) {
  if (variant === "rail") {
    return (
      <p className="signal-sidenav__test signal-sidenav__test--rail" role="status" aria-label={`${SHELL_COPY.testMode}. ${SHELL_COPY.testModeDetail}`}>
        <SignalIcon name="warning" size={20} />
        <span aria-hidden="true">{SHELL_COPY.testModeShort}</span>
      </p>
    );
  }
  return (
    <p className={cx("signal-sidenav__test", variant === "bar" && "signal-sidenav__test--bar")} role="status">
      <SignalIcon name="warning" size={20} />
      <span>
        <strong>{SHELL_COPY.testMode}</strong>
        {variant === "full" && <span className="signal-sidenav__test-detail">{SHELL_COPY.testModeDetail}</span>}
      </span>
    </p>
  );
}

function StatusBlock({ mode }: { mode: SideNavMode }) {
  const { data: quota, isPending, isError } = useQuota();
  const rail = mode === "rail";
  // Fixture responses spend no real requests, so a meter would mislead.
  if (quota?.mode === "fake") {
    return <div className="signal-sidenav__status"><TestModeChip variant={rail ? "rail" : "full"} /></div>;
  }
  const state = capacity(quota, isPending, isError);
  if (rail) {
    return (
      <div className="signal-sidenav__status">
        <Link to="/settings#quota-heading" className="signal-sidenav__quota signal-sidenav__quota--rail signal-on-dark" title={state.tooltip ?? state.text}>
          <SignalIcon name={state.reached ? "warning" : "gauge"} size={20} />
          <span aria-hidden="true">{SHELL_COPY.quotaShort}</span>
          <span className="signal-visually-hidden" role="status">{state.sentence ?? state.text}</span>
        </Link>
      </div>
    );
  }
  return (
    <div className="signal-sidenav__status">
      <Link to="/settings#quota-heading" className="signal-sidenav__quota signal-on-dark">
        <span className="signal-sidenav__quota-label">{SHELL_COPY.quotaLabel}</span>
        {state.meter && <MeterBar value={state.meter.value} max={state.meter.max} onDark />}
        <span className="signal-sidenav__quota-value" role="status" aria-label={state.sentence}>
          {state.reached && <SignalIcon name="warning" size={16} />}
          {state.text}
        </span>
      </Link>
    </div>
  );
}

function AccountActions({ onDone }: { onDone?: () => void }) {
  const logout = useLogout();
  const tour = useTour();
  return <>
    <button
      type="button"
      data-tour="replay-tour-desktop"
      className="signal-account-action"
      onClick={() => {
        tour.replay();
        onDone?.();
      }}
    >
      Replay introduction
    </button>
    <button type="button" className="signal-account-action" onClick={() => logout.mutate()}>
      Sign out
    </button>
  </>;
}

function AccountBlock({ mode, role }: { mode: SideNavMode; role: SignalNavRole }) {
  const { data: me } = useMe();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget as Node | null;
    if (next && (event.currentTarget.contains(next) || next === triggerRef.current)) return;
    setOpen(false);
  }

  if (!me) return null;
  const details = <>
    <p title={me.display_name}>Signed in as <strong>{me.display_name}</strong></p>
    <p className="signal-account__email" title={me.email}>{me.email}</p>
  </>;

  // The drawer is already a disclosure the person opened, so the account
  // details sit in it directly instead of behind a second one.
  if (mode === "drawer") {
    return (
      <div className="signal-sidenav__account signal-sidenav__account--inline">
        {details}
        <AccountActions />
      </div>
    );
  }

  return (
    <div className="signal-sidenav__account signal-account" onBlur={handleBlur}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls="signal-account-panel"
        aria-label={`Account: ${me.display_name}, ${ROLE_LABEL[role]}`}
        data-tour="replay-tour-account"
        className="signal-account__trigger signal-on-dark"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="signal-account__initials" aria-hidden="true">{initials(me.display_name)}</span>
        <span className={cx("signal-account__identity", mode === "rail" && "signal-visually-hidden")}>
          <span className="signal-account__name" title={me.display_name}>{me.display_name}</span>
          <span className="signal-account__role">{ROLE_LABEL[role]}</span>
        </span>
        {mode !== "rail" && <SignalIcon name={open ? "chevron-down" : "chevron-up"} size={16} />}
      </button>
      {open && (
        <div id="signal-account-panel" className="signal-account__panel">
          {details}
          <AccountActions onDone={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

function NavItem({ item, mode, current, count, initialFocus = false }: {
  item: SignalNavigationRoute;
  mode: SideNavMode;
  current: boolean;
  count?: number;
  // The drawer opens with focus on its first destination.
  initialFocus?: boolean;
}) {
  const rail = mode === "rail";
  const badge = count !== undefined && count > 0 ? count : undefined;
  return (
    <li>
      <Link
        to={item.to}
        className="signal-sidenav__item signal-on-dark"
        aria-current={current ? "page" : undefined}
        title={rail ? item.label : undefined}
        data-dialog-initial-focus={initialFocus ? "" : undefined}
      >
        <span className="signal-sidenav__icon">
          <SignalIcon name={item.icon} size={rail ? 24 : 20} />
          {rail && badge !== undefined && <CountBadge value={badge} onDark decorative />}
        </span>
        {/* The rail shows the short word; the link is still named in full. */}
        <span className="signal-sidenav__label" aria-hidden={rail ? true : undefined}>{rail ? item.shortLabel : item.label}</span>
        {rail && <span className="signal-visually-hidden">{item.label}</span>}
        {!rail && badge !== undefined && <CountBadge value={badge} onDark decorative />}
        {badge !== undefined && <span className="signal-visually-hidden">{`, ${SHELL_COPY.needsYou(badge)}`}</span>}
      </Link>
    </li>
  );
}

function SideNavContent({ mode, role, navId, onToggle, expanded }: {
  mode: SideNavMode;
  role: SignalNavRole;
  navId: string;
  // Absent in the drawer, which has its own Close control.
  onToggle?: () => void;
  expanded: boolean;
}) {
  const location = useLocation();
  const headingPrefix = useId();
  const stats = useDashboardStats();
  const home = SIGNAL_NAVIGATION_HOME[role];
  const items = useMemo(() => SIGNAL_NAVIGATION.filter((item) => item.roles.includes(role)), [role]);
  const sections = SIGNAL_NAVIGATION_SECTIONS
    .map((section) => ({ ...section, items: items.filter((item) => item.section === section.id) }))
    .filter((section) => section.items.length > 0);
  const counts: Partial<Record<NonNullable<SignalNavigationRoute["badge"]>, number>> = {
    needs_you: stats.data?.needs_attention_count,
  };
  const rail = mode === "rail";

  return <>
    {mode !== "drawer" && (
      <div className="signal-sidenav__brand">
        {home && (
          <Link to={home.to} className="signal-brand-link signal-on-dark" aria-label={`VERIDICAL, ${home.label}`}>
            <SignalMark inverse />
            {!rail && <SignalWordmark inverse />}
          </Link>
        )}
        {onToggle && (
          <button
            type="button"
            className="signal-icon-button signal-sidenav__toggle signal-on-dark"
            aria-label={expanded ? SHELL_COPY.collapse : SHELL_COPY.expand}
            title={expanded ? SHELL_COPY.collapse : SHELL_COPY.expand}
            aria-expanded={expanded}
            aria-controls={navId}
            onClick={onToggle}
          >
            <SignalIcon name={expanded ? "chevron-left" : "chevron-right"} />
          </button>
        )}
      </div>
    )}
    <nav id={navId} aria-label={SHELL_COPY.navigation} className="signal-sidenav__nav">
      {sections.map((section) => {
        const headingId = section.label ? `${headingPrefix}-${section.id}` : undefined;
        return (
          <div key={section.id} className={cx("signal-sidenav__section", section.pinned && "signal-sidenav__section--pinned")}>
            {section.label && (rail
              // The rail has no room for the words; a rule keeps the grouping.
              ? <><hr className="signal-sidenav__rule" /><h2 id={headingId} className="signal-visually-hidden">{section.label}</h2></>
              : <h2 id={headingId} className="signal-sidenav__heading">{section.label}</h2>)}
            <ul aria-labelledby={headingId}>
              {section.items.map((item, index) => (
                <NavItem
                  key={item.id}
                  item={item}
                  mode={mode}
                  current={item.matches(location.pathname)}
                  count={item.badge ? counts[item.badge] : undefined}
                  initialFocus={mode === "drawer" && section === sections[0] && index === 0}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
    <StatusBlock mode={mode} />
    <AccountBlock mode={mode} role={role} />
  </>;
}

function DrawerBar({ role, navId }: { role: SignalNavRole; navId: string }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const { data: quota } = useQuota();
  const home = SIGNAL_NAVIGATION_HOME[role];
  const openedAt = useRef(location.key);

  // Choosing a destination closes the drawer.
  useEffect(() => {
    if (open && openedAt.current !== location.key) setOpen(false);
  }, [location.key, open]);

  return (
    <header className="signal-topbar">
      <button
        type="button"
        className="signal-topbar__menu signal-on-dark"
        aria-expanded={open}
        aria-controls={navId}
        onClick={() => {
          openedAt.current = location.key;
          setOpen(true);
        }}
      >
        <SignalIcon name="menu" />
        <span>{SHELL_COPY.menu}</span>
      </button>
      {home && (
        <Link to={home.to} className="signal-brand-link signal-on-dark" aria-label={`VERIDICAL, ${home.label}`}>
          <SignalMark inverse />
          <SignalWordmark inverse />
        </Link>
      )}
      {quota?.mode === "fake" && <TestModeChip variant="bar" />}
      {open && (
        <Dialog
          title={SHELL_COPY.menu}
          placement="start"
          closeLabel={SHELL_COPY.closeMenu}
          onClose={() => setOpen(false)}
          className="signal-sidenav signal-sidenav--drawer"
        >
          <SideNavContent mode="drawer" role={role} navId={navId} expanded />
        </Dialog>
      )}
    </header>
  );
}

function ShellFrame({ children }: { children?: ReactNode }) {
  const location = useLocation();
  const navId = useId();
  // Panelist accounts arrive with the Panel work; until then every signed-in
  // account is an instructor.
  const role: SignalNavRole = "instructor";
  const drawer = useMediaQuery("(max-width: 1023px)", false);
  const narrow = useMediaQuery("(max-width: 1199px)", false);
  const workbench = isWorkbenchRoute(location.pathname);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  // Where the working area needs the width the navigation starts as a rail.
  // Expanding it there lasts for that visit and is not remembered.
  const [expandedFor, setExpandedFor] = useState<string>();
  const constrained = narrow || workbench;
  const expanded = constrained ? expandedFor === location.pathname : !collapsed;
  const mode: SideNavMode = drawer ? "drawer" : expanded ? "expanded" : "rail";

  function toggle() {
    if (constrained) {
      setExpandedFor(expanded ? undefined : location.pathname);
      return;
    }
    const next = !collapsed;
    setCollapsed(next);
    writeCollapsed(next);
  }

  return (
    <div className="signal-theme signal-app" data-design="signal" data-nav-mode={mode}>
      <a href="#main-content" className="signal-skip-link">Skip to main content</a>
      {drawer
        ? <DrawerBar role={role} navId={navId} />
        : (
          <aside className={cx("signal-sidenav", `signal-sidenav--${mode}`)}>
            <SideNavContent mode={mode} role={role} navId={navId} onToggle={toggle} expanded={expanded} />
          </aside>
        )}
      <main id="main-content" tabIndex={-1} className="signal-workspace-main" data-workbench={workbench ? "true" : undefined}>
        {children ?? <Outlet />}
      </main>
      <CoachMark />
    </div>
  );
}

export function SideNavShell({ children }: { children?: ReactNode }) {
  return (
    <TourProvider>
      <BackgroundUploadsProvider>
        <ShellFrame>{children}</ShellFrame>
      </BackgroundUploadsProvider>
    </TourProvider>
  );
}
