// Panelist home (/my-sheets, spec 4.13; V-116). "My manuscripts": one calm
// card for each manuscript the instructor assigned, showing its title and
// group, where the panelist's own score sheet stands, a chair chip with the
// result state when they chair the group, and the one thing to do next.
// Nothing here shows another panelist, and earlier checks stay folded.
import { useRef } from "react";
import type { HomeCheckOut } from "../api/types";
import { panelistDeskPath } from "../config/signalRoutes";
import { formatDate } from "../domain/localDate";
import { groupDisplayName } from "../domain/manuscriptLabel";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { EmptyState } from "../ui/EmptyState";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/StatusChip";
import { IconChip } from "../ui/SetupVisuals";
import { latestRows, type HomeRow as Row } from "./homeRows";
import { usePanelHome } from "./usePanel";

/** A desk reached from the list: where it goes and what the link says. */
function nextStep(row: Row, check: HomeCheckOut, quiet?: "quiet") {
  const label = `${row.group.group_name}, check ${check.check_run_id}`;
  const chairWaiting = row.group.is_chair === true && check.sheet_state === "submitted" && !check.result_recorded;
  if (chairWaiting) {
    return { to: panelistDeskPath(check.check_run_id, "result"), text: "Record the result", name: `Record the result, ${label}`, variant: quiet ?? "primary" } as const;
  }
  // A recorded result closes the sheet for everyone: nothing to start or continue.
  if (check.result_recorded && check.sheet_state !== "submitted") {
    return { to: panelistDeskPath(check.check_run_id), text: "Open manuscript", name: `Open manuscript, ${label}`, variant: quiet ?? "secondary" } as const;
  }
  switch (check.sheet_state) {
    case "not_started":
      return { to: panelistDeskPath(check.check_run_id), text: "Start scoring", name: `Start scoring, ${label}`, variant: quiet ?? "primary" } as const;
    case "draft":
    case "reopened":
      return { to: panelistDeskPath(check.check_run_id), text: "Continue scoring", name: `Continue scoring, ${label}`, variant: quiet ?? "primary" } as const;
    case "submitted":
      return { to: panelistDeskPath(check.check_run_id), text: "Open manuscript", name: `Open manuscript, ${label}`, variant: quiet ?? "secondary" } as const;
  }
}

function SheetStateChip({ check }: { check: HomeCheckOut }) {
  if (check.result_recorded && check.sheet_state !== "submitted") return <IconChip icon="minus">Not submitted</IconChip>;
  switch (check.sheet_state) {
    case "not_started": return <IconChip icon="clock">Not started</IconChip>;
    case "draft": return <IconChip icon="pencil" tone="info">Started</IconChip>;
    case "reopened": return <StatusChip tone="warning" icon="clock">Reopened</StatusChip>;
    case "submitted": return <StatusChip tone="success">Submitted</StatusChip>;
  }
}

function StepLink({ row, check, quiet }: { row: Row; check: HomeCheckOut; quiet?: "quiet" }) {
  const step = nextStep(row, check, quiet);
  return <ActionLink to={step.to} variant={step.variant} aria-label={step.name}>{step.text}</ActionLink>;
}

function EarlierChecks({ row }: { row: Row }) {
  if (!row.earlier?.length) return null;
  return (
    <Disclosure summary={`Earlier checks (${row.earlier.length})`} summaryLabel={`Earlier checks of ${row.group.group_name} (${row.earlier.length})`}>
      <ul className="signal-panel-home__earlier">
        {row.earlier.map((check) => (
          <li key={check.check_run_id}>
            <span>{check.manuscript_original_filename ?? "Manuscript"}, check {check.check_run_id}{check.finished_at ? `, ${formatDate(check.finished_at)}` : ""}</span>
            <SheetStateChip check={check} />
            <StepLink row={row} check={check} quiet="quiet" />
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function ManuscriptCard({ row }: { row: Row }) {
  const { group, check } = row;
  const title = group.group_title ?? check.manuscript_original_filename ?? "Manuscript";
  return (
    <li>
      <article className="signal-panelist-card" aria-label={`${title}, ${groupDisplayName(group.group_name)}`}>
        <div className="signal-panelist-card__identity">
          <h2>{title}</h2>
          <p className="signal-field-hint">{groupDisplayName(group.group_name)}</p>
        </div>
        <p className="signal-vis-chips">
          <SheetStateChip check={check} />
          {group.is_chair && <StatusChip tone="info" icon="panel">Chair</StatusChip>}
          {check.result_recorded
            ? <StatusChip tone="success">Result recorded</StatusChip>
            : group.is_chair && <IconChip icon="clock">Result not recorded</IconChip>}
        </p>
        <div className="signal-panelist-card__action"><StepLink row={row} check={check} /></div>
        <EarlierChecks row={row} />
      </article>
    </li>
  );
}

export function PanelistHomePage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("My manuscripts - VERIDICAL", headingRef);
  const home = usePanelHome();

  const header = <PageHeader title="My manuscripts" headingRef={headingRef} purpose={<p>Manuscripts the instructor assigned to you. Each shows its latest check.</p>} />;

  if (home.isPending) {
    return <div className="signal-route signal-page-flow">{header}<Panel><Skeleton label="Loading your manuscripts" lines={4} /></Panel></div>;
  }
  if (home.isError) {
    return (
      <div className="signal-route signal-page-flow">
        {header}
        <Alert title="Your manuscripts could not be loaded" tone="error" role="alert">
          <p>Your work has not changed.</p>
          <Button variant="secondary" onClick={() => { void home.refetch(); }}>Try again</Button>
        </Alert>
      </div>
    );
  }

  // What still needs the panelist comes first, the server's order within each part.
  const rows = latestRows(home.data.items);
  const open = (row: Row) => row.check.sheet_state !== "submitted" && !row.check.result_recorded;
  const waiting = rows.filter(open);
  const done = rows.filter((row) => !open(row));
  return (
    <div className="signal-route signal-page-flow">
      {header}
      {rows.length === 0 ? (
        <Panel flow="none">
          <EmptyState title="Nothing assigned yet"><p>The instructor assigns manuscripts to you. Check back later or ask the instructor.</p></EmptyState>
        </Panel>
      ) : (
        <ul className="signal-panelist-cards" aria-label="Your manuscripts">
          {[...waiting, ...done].map((row) => <ManuscriptCard key={row.group.group_id} row={row} />)}
        </ul>
      )}
    </div>
  );
}
