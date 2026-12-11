// The panelist's shell (V-116): a top bar instead of the instructor's side
// navigation, in the panelist's own accent, with the product name, "My
// manuscripts", the role, the account and sign out. A panelist has no set-up,
// no records and no AI budget, so nothing admin-like is drawn here.
import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { useLogout, useMe } from "../auth/useAuth";
import { SIGNAL_NAVIGATION, SIGNAL_NAVIGATION_HOME } from "../config/signalRoutes";
import { SignalIcon } from "../ui/icons";
import { SignalMark, SignalWordmark } from "../ui/SignalMark";
import { ChangePasswordDialog } from "./ChangePasswordDialog";
import { useServiceMode } from "./useServiceMode";

const PANELIST_ROLE_LABEL = "Panelist";

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("");
}

function AccountMenu() {
  const { data: me } = useMe();
  const logout = useLogout();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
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

  function onBlur(event: FocusEvent<HTMLElement>) {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setOpen(false);
  }

  if (!me) return null;
  return (
    <div className="signal-account signal-panelist-bar__account" onBlur={onBlur}>
      <button ref={triggerRef} type="button" className="signal-panelist-bar__account-trigger signal-on-dark"
        aria-expanded={open} aria-controls="signal-account-panel"
        aria-label={`Account: ${me.display_name}, ${PANELIST_ROLE_LABEL}`}
        onClick={() => setOpen((value) => !value)}>
        <span className="signal-panelist-bar__initials" aria-hidden="true">{initials(me.display_name)}</span>
        <span className="signal-panelist-bar__name" title={me.display_name}>{me.display_name}</span>
        <SignalIcon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open && (
        <div id="signal-account-panel" className="signal-account__panel">
          <p title={me.display_name}>Signed in as <strong>{me.display_name}</strong></p>
          <p className="signal-account__email" title={me.email}>{me.email}</p>
          <button type="button" className="signal-account-action" onClick={() => setChanging(true)}>Change password</button>
          <button type="button" className="signal-account-action" onClick={() => logout.mutate()}>Sign out</button>
        </div>
      )}
      {changing && <ChangePasswordDialog onClose={() => { setChanging(false); setOpen(false); }} />}
    </div>
  );
}

export function PanelistShell({ children }: { children?: ReactNode }) {
  const location = useLocation();
  // A panelist has no AI budget to read, but the suggestions on a score sheet
  // are fixtures in test mode, so they are told.
  const { data: service } = useServiceMode();
  const home = SIGNAL_NAVIGATION_HOME.panelist;
  const items = SIGNAL_NAVIGATION.filter((item) => item.roles.includes("panelist"));
  return (
    <div className="signal-theme signal-app signal-app--panelist" data-design="signal" data-role="panelist">
      <a href="#main-content" className="signal-skip-link">Skip to main content</a>
      <header className="signal-panelist-bar">
        <Link to={home.to} className="signal-brand-link signal-on-dark" aria-label={`VERIDICAL, ${home.label}`}>
          <SignalMark inverse />
          <SignalWordmark inverse />
        </Link>
        <nav aria-label="Primary navigation" className="signal-panelist-bar__nav">
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <Link to={item.to} className="signal-panelist-bar__link signal-on-dark" aria-current={item.matches(location.pathname) ? "page" : undefined}>
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <span className="signal-panelist-bar__role">{PANELIST_ROLE_LABEL}</span>
        {service?.fake_llm && (
          <p className="signal-topbar__test" role="status">
            <SignalIcon name="flask" size={16} />
            <strong>Test mode</strong>
            <span className="signal-visually-hidden">. AI responses are fixtures.</span>
          </p>
        )}
        <AccountMenu />
      </header>
      <main id="main-content" tabIndex={-1} className="signal-workspace-main">
        {children ?? <Outlet />}
      </main>
    </div>
  );
}
