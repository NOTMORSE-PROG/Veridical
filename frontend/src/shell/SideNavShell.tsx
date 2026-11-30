// Signed-in shell: a side navigation of places, then the page. The
// navigation is a full column on a wide window, an icon rail where the
// working area needs the width, and a drawer behind "Menu" when the window
// is too narrow for a side column (a zoomed or very narrow desktop window).
// What it lists comes from config/signalRoutes.ts; nothing here names a
// destination.
//
// The column and the rail are the same markup: every row is a square cell
// for its icon, then its words. Collapsing only narrows the column, so the
// icons stay put and the words are clipped away. In the rail the words are
// still each control's name, and they show beside it on hover and on focus.
import { type FocusEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { useQuota } from "../api/useQuota";
import { useLogout, useMe } from "../auth/useAuth";
import {
  accountRole,
  isWorkbenchRoute,
  SIGNAL_NAVIGATION,
  SIGNAL_NAVIGATION_BADGE_MAX,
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
import { SignalMark, SignalWordmark } from "../ui/SignalMark";
import { cx } from "../ui/cx";
import { useMediaQuery } from "../ui/useMediaQuery";
import { BackgroundUploadsProvider } from "../upload/BackgroundUploads";
import { QUOTA_COPY, quotaCapacity } from "./quotaCapacity";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import { RailTipAnchor } from "./RailTip";
import { useServiceMode } from "./useServiceMode";

export type SideNavMode = "expanded" | "rail" | "drawer";

const ROLE_LABEL: Record<SignalNavRole, string> = { instructor: "Instructor", panelist: "Panelist" };

const SHELL_COPY = {
  navigation: "Primary navigation",
  collapse: "Collapse navigation",
  expand: "Expand navigation",
  collapseShort: "Collapse",
  expandShort: "Expand",
  menu: "Menu",
  closeMenu: "Close menu",
  testMode: "Test mode",
  testModeDetail: "AI responses are fixtures.",
  quotaLabel: QUOTA_COPY.label,
  needsYou: (count: number) => count === 1 ? "1 needs you" : `${count.toLocaleString()} need you`,
} as const;

// The badge stays a small pill however much is waiting; the link's name and
// the rail's tip always carry the real number.
function badgeText(count: number): string {
  return count > SIGNAL_NAVIGATION_BADGE_MAX ? `${SIGNAL_NAVIGATION_BADGE_MAX}+` : count.toLocaleString();
}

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

// The top bar of a narrow window has room for the two words only.
function TestModeChip() {
  return (
    <p className="signal-topbar__test" role="status">
      <SignalIcon name="flask" size={16} />
      <strong>{SHELL_COPY.testMode}</strong>
    </p>
  );
}

function TestModeNotice({ mode }: { mode: SideNavMode }) {
  const rail = mode === "rail";
  return (
    <RailTipAnchor tip={`${SHELL_COPY.testMode}. ${SHELL_COPY.testModeDetail}`} enabled={rail}>
      {/* In the rail the words are clipped away, so the notice takes focus
          there: a keyboard user reaches the same tip a pointer does. */}
      <p className="signal-sidenav__item signal-sidenav__test signal-on-dark" role="status" tabIndex={rail ? 0 : undefined}>
        <span className="signal-sidenav__cell">
          <span className="signal-sidenav__test-mark"><SignalIcon name="flask" /></span>
        </span>
        <span className="signal-sidenav__text">
          <strong className="signal-sidenav__primary">{SHELL_COPY.testMode}</strong>
          <span className="signal-sidenav__secondary">{SHELL_COPY.testModeDetail}</span>
        </span>
      </p>
    </RailTipAnchor>
  );
}

function PanelistStatusBlock({ mode }: { mode: SideNavMode }) {
  // A panelist has no AI budget to watch, but the suggestions on their sheet
  // are fixtures in test mode, so they are told.
  const { data: service } = useServiceMode();
  if (!service?.fake_llm) return null;
  return <TestModeNotice mode={mode} />;
}

// The share of today's requests still left, drawn as a ring. Decoration: the
// words beside it (or its tip, in the rail) carry the numbers.
function QuotaRing({ value, max }: { value: number; max: number }) {
  const share = max > 0 ? Math.min(Math.max(value / max, 0), 1) : 0;
  return (
    <svg aria-hidden="true" focusable="false" className="signal-sidenav__ring" viewBox="0 0 24 24">
      <circle className="signal-sidenav__ring-track" cx="12" cy="12" r="9" />
      <circle className="signal-sidenav__ring-value" cx="12" cy="12" r="9" pathLength={100} strokeDasharray={`${Math.round(share * 100)} 100`} />
    </svg>
  );
}

function StatusBlock({ mode }: { mode: SideNavMode }) {
  const { data: quota, isPending, isError } = useQuota();
  // Fixture responses spend no real requests, so a meter would mislead.
  if (quota?.mode === "fake") return <TestModeNotice mode={mode} />;
  const state = quotaCapacity(quota, isPending, isError);
  return (
    <RailTipAnchor tip={state.tooltip ?? state.text} enabled={mode === "rail"}>
      <Link to="/settings#quota-heading" className="signal-sidenav__item signal-sidenav__quota signal-on-dark">
        <span className="signal-sidenav__cell">
          {/* An empty budget changes the shape, not only the amount drawn. */}
          {state.reached
            ? <SignalIcon name="warning" />
            : state.meter
              ? <QuotaRing value={state.meter.value} max={state.meter.max} />
              : <SignalIcon name="gauge" />}
        </span>
        <span className="signal-sidenav__text">
          <span className="signal-sidenav__secondary">{SHELL_COPY.quotaLabel}</span>
          <span className="signal-sidenav__primary signal-sidenav__quota-value" role="status" aria-label={state.sentence}>{state.text}</span>
        </span>
      </Link>
    </RailTipAnchor>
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

  function handleBlur(event: FocusEvent<HTMLElement>) {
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

  const rail = mode === "rail";
  return (
    <RailTipAnchor
      className="signal-sidenav__account signal-account"
      tip={`${me.display_name}, ${ROLE_LABEL[role]}`}
      // The open panel already says who is signed in.
      enabled={rail && !open}
      onBlur={handleBlur}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls="signal-account-panel"
        aria-label={`Account: ${me.display_name}, ${ROLE_LABEL[role]}`}
        data-tour={role === "instructor" ? "replay-tour-account" : undefined}
        className="signal-sidenav__item signal-account__trigger signal-on-dark"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="signal-sidenav__cell">
          <span className="signal-account__initials" aria-hidden="true">{initials(me.display_name)}</span>
        </span>
        <span className="signal-sidenav__text">
          <span className="signal-sidenav__primary" title={rail ? undefined : me.display_name}>{me.display_name}</span>
          <span className="signal-sidenav__secondary">{ROLE_LABEL[role]}</span>
        </span>
        {!rail && <span className="signal-sidenav__trail"><SignalIcon name={open ? "chevron-down" : "chevron-up"} size={16} /></span>}
      </button>
      {open && (
        <div id="signal-account-panel" className="signal-account__panel">
          {details}
          {role === "panelist"
            ? <PanelistAccountActions onDone={() => setOpen(false)} />
            : <AccountActions onDone={() => setOpen(false)} />}
        </div>
      )}
    </RailTipAnchor>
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
  const waiting = badge !== undefined ? `, ${SHELL_COPY.needsYou(badge)}` : "";
  return (
    <RailTipAnchor as="li" tip={`${item.label}${waiting}`} enabled={rail}>
      <Link
        to={item.to}
        className="signal-sidenav__item signal-on-dark"
        aria-current={current ? "page" : undefined}
        data-dialog-initial-focus={initialFocus ? "" : undefined}
      >
        <span className="signal-sidenav__cell">
          <SignalIcon name={item.icon} />
          {/* On the icon's corner in the rail, at the end of the row otherwise. */}
          {rail && badge !== undefined && <span className="signal-sidenav__pip" aria-hidden="true">{badgeText(badge)}</span>}
        </span>
        <span className="signal-sidenav__label">{item.label}</span>
        {!rail && badge !== undefined && (
          <span className="signal-count-badge signal-count-badge--on-dark signal-sidenav__trail" aria-hidden="true">{badgeText(badge)}</span>
        )}
        {waiting && <span className="signal-visually-hidden">{waiting}</span>}
      </Link>
    </RailTipAnchor>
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
  const toggleLabel = expanded ? SHELL_COPY.collapse : SHELL_COPY.expand;

  return <>
    {mode !== "drawer" && (
      <div className="signal-sidenav__brand">
        {home && (
          <Link to={home.to} className="signal-brand-link signal-on-dark" aria-label={`VERIDICAL, ${home.label}`}>
            <span className="signal-sidenav__cell"><SignalMark inverse /></span>
            <span className="signal-sidenav__wordmark"><SignalWordmark inverse /></span>
          </Link>
        )}
      </div>
    )}
    <nav id={navId} aria-label={SHELL_COPY.navigation} className="signal-sidenav__nav">
      {sections.map((section) => {
        const headingId = section.label ? `${headingPrefix}-${section.id}` : undefined;
        return (
          <div key={section.id} className={cx("signal-sidenav__section", section.pinned && "signal-sidenav__section--pinned")}>
            {/* The heading keeps its place in the rail, where a short rule is
                drawn in it instead of the words. */}
            {section.label && <h2 id={headingId} className="signal-sidenav__heading"><span>{section.label}</span></h2>}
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
    <div className="signal-sidenav__foot">
      {role === "panelist" ? <PanelistStatusBlock mode={mode} /> : <StatusBlock mode={mode} />}
      {/* Kept in one place, collapsed or expanded, so the same spot undoes it. */}
      {onToggle && (
        <RailTipAnchor tip={toggleLabel} enabled={mode === "rail"}>
          <button
            type="button"
            className="signal-sidenav__item signal-sidenav__toggle signal-on-dark"
            aria-label={toggleLabel}
            aria-expanded={expanded}
            aria-controls={navId}
            onClick={onToggle}
          >
            <span className="signal-sidenav__cell"><SignalIcon name={expanded ? "panel-collapse" : "panel-expand"} /></span>
            <span className="signal-sidenav__label">{expanded ? SHELL_COPY.collapseShort : SHELL_COPY.expandShort}</span>
          </button>
        </RailTipAnchor>
      )}
      <AccountBlock mode={mode} role={role} />
    </div>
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
      {fixtures && <TestModeChip />}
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
          // A workbench lays its panes out again at every width, so the
          // column changes width there in one step instead of gliding.
          <aside className={cx("signal-sidenav", `signal-sidenav--${mode}`, workbench && "signal-sidenav--steady")}>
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
