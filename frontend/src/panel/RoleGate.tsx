// Shell routes by role (V-109, D-039). The server is the real guard: every
// instructor route answers 403 to a panelist. This only keeps a panelist
// from landing on a screen that would fail piece by piece, and gives them
// one plain way home instead.
import { type ReactNode, useRef } from "react";
import { useMe } from "../auth/useAuth";
import { accountRole, PANELIST_HOME, SIGNED_IN_HOME, type SignalNavRole } from "../config/signalRoutes";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";

const COPY: Record<SignalNavRole, { title: string; body: string; action: string; to: string }> = {
  // Shown to a panelist who opened an instructor address.
  panelist: {
    title: "This page is not part of your access",
    body: "It is not available for panel members. You can score the manuscripts the instructor assigned to you from My manuscripts.",
    action: "Go to my manuscripts",
    to: PANELIST_HOME,
  },
  // Shown to an instructor who opened a panelist address.
  instructor: {
    title: "This page is for panel members",
    body: "Panel members score their assigned manuscripts here. Your own work starts from Overview.",
    action: "Go to Overview",
    to: SIGNED_IN_HOME,
  },
};

export function RoleUnavailablePage({ viewer }: { viewer: SignalNavRole }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const copy = COPY[viewer];
  useRouteFocus("Not available - VERIDICAL", headingRef);
  return (
    <div className="signal-route signal-page-flow">
      <PageHeader title={copy.title} headingRef={headingRef} />
      <Panel flow="copy">
        <p>{copy.body}</p>
        <div><ActionLink to={copy.to} variant="primary">{copy.action}</ActionLink></div>
      </Panel>
    </div>
  );
}

export function RequireRole({ role, children }: { role: SignalNavRole; children: ReactNode }) {
  const { data: me } = useMe();
  const viewer = accountRole(me);
  if (viewer !== role) return <RoleUnavailablePage viewer={viewer} />;
  return <>{children}</>;
}
