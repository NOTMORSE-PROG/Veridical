// Signed-in shell: a side navigation of places, then the page. The
// navigation is a full column on a wide window, a labelled rail where the
// working area needs the width, and a drawer behind "Menu" when the window
// is too narrow for a side column (a zoomed or very narrow desktop window).
// What it lists comes from config/signalRoutes.ts; nothing here names a
// destination.
import { type FocusEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { useQuota } from "../api/useQuota";
import { useLogout, useMe } from "../auth/useAuth";
import {
  accountRole,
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
import { QUOTA_COPY, quotaCapacity } from "./quotaCapacity";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import { useServiceMode } from "./useServiceMode";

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
  quotaLabel: QUOTA_COPY.label,
  quotaShort: "AI",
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

function PanelistStatusBlock({ mode }: { mode: SideNavMode }) {
  // A panelist has no AI budget to watch, but the suggestions on their sheet
  // are fixtures in test mode, so they are told.
  const { data: service } = useServiceMode();
  if (!service?.fake_llm) return null;
  return <div className="signal-sidenav__status"><TestModeChip variant={mode === "rail" ? "rail" : "full"} /></div>;
}

function StatusBlock({ mode }: { mode: SideNavMode }) {
  const { data: quota, isPending, isError } = useQuota();
  const rail = mode === "rail";
  // Fixture responses spend no real requests, so a meter would mislead.
  if (quota?.mode === "fake") {
    return <div className="signal-sidenav__status"><TestModeChip variant={rail ? "rail" : "full"} /></div>;
  }
  const state = quotaCapacity(quota, isPending, isError);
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

function PanelistAccountActions({ onDone }: { onDone?: () => void }) {
  const logout = useLogout();
  const [changing, setChanging] = useState(false);
  return <>
    <button type="button" className="signal-account-action" onClick={() => setChanging(true)}>
      Change password
    </button>
    <button type="button" className="signal-account-action" onClick={() => logout.mutate()}>
      Sign out
    </button>
    {changing && <ChangePasswordDialog onClose={() => { setChanging(false); onDone?.(); }} />}
  </>;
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
        {role === "panelist" ? <PanelistAccountActions /> : <AccountActions />}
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
        data-tour={role === "instructor" ? "replay-tour-account" : undefined}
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
          {role === "panelist"
            ? <PanelistAccountActions onDone={() => setOpen(false)} />
            : <AccountActions onDone={() => setOpen(false)} />}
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
  // The count is instructor work; a panelist's session is refused there.
  const stats = useDashboardStats({ enabled: role === "instructor" });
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
    {role === "panelist" ? <PanelistStatusBlock mode={mode} /> : <StatusBlock mode={mode} />}
    <AccountBlock mode={mode} role={role} />
  </>;
}

function DrawerBar({ role, navId }: { role: SignalNavRole; navId: string }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const { data: quota } = useQuota({ enabled: role === "instructor" });
  const { data: service } = useServiceMode({ enabled: role === "panelist" });
  const fixtures = role === "panelist" ? service?.fake_llm === true : quota?.mode === "fake";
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
      {fixtures && <TestModeChip variant="bar" />}
      {open && (
        <Dialog
          title={SHELL_COPY.menu}
          placement="start"
          closeLabel={SHELL_COPY.closeMenu}
          onClose={() => setOpen(false)}
          className="signal-sidenav-drawer"
        >
          <SideNavContent mode="drawer" role={role} navId={navId} expanded />
        </Dialog>
      )}
    </header>
  );
}

function ShellFrame({ role, children }: { role: SignalNavRole; children?: ReactNode }) {
  const location = useLocation();
  const navId = useId();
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
      {role === "instructor" && <CoachMark />}
    </div>
  );
}

export function SideNavShell({ children }: { children?: ReactNode }) {
  const { data: me } = useMe();
  // The same shell, driven by the account's role. A panelist gets only their
  // own destination, no tour and no upload tray: those are instructor work.
  if (accountRole(me) === "panelist") return <ShellFrame role="panelist">{children}</ShellFrame>;
  return (
    <TourProvider>
      <BackgroundUploadsProvider>
        <ShellFrame role="instructor">{children}</ShellFrame>
      </BackgroundUploadsProvider>
    </TourProvider>
  );
}
