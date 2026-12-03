// Panelist home (/my-sheets, V-109, spec 4.13; backend V-103). The panelist's
// only destination: the checks the instructor assigned to them, with the
// state of their own score sheet. Nothing here shows the readiness band, the
// instructor's decision or any other panelist.
import { useRef } from "react";
import { useSearchParams } from "react-router";
import type { HomeCheckOut } from "../api/types";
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
import { StatTile } from "../ui/StatTile";
import { StatusChip } from "../ui/StatusChip";
import { IconChip } from "../ui/SetupVisuals";
import { Tabs } from "../ui/Tabs";
import { tabPanelProps } from "../ui/tabIds";
import { latestRows, type HomeRow as Row } from "./homeRows";
import { usePanelHome } from "./usePanel";

type HomeTab = "to_score" | "submitted";
const TABS_ID = "my-sheets-tabs";

function EarlierChecks({ row }: { row: Row }) {
  if (!row.earlier?.length) return null;
  return (
    <Disclosure summary={`Earlier checks (${row.earlier.length})`} summaryLabel={`Earlier checks of ${row.group.group_name} (${row.earlier.length})`}>
      <ul className="signal-panel-home__earlier">
        {row.earlier.map((check) => (
          <li key={check.check_run_id}>
            <span>{check.manuscript_original_filename ?? "Manuscript"}, check {check.check_run_id}{check.finished_at ? `, ${formatDate(check.finished_at)}` : ""}</span>
            {stateCell(check)}
            {rowAction({ group: row.group, check }, "quiet")}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function rowAction(row: Row, quiet?: "quiet") {
  const label = `${row.group.group_name}, check ${row.check.check_run_id}`;
  const to = `/my-sheets/${row.check.check_run_id}`;
  switch (row.check.sheet_state) {
    case "not_started":
      return <ActionLink to={to} variant={quiet ?? "primary"} aria-label={`Open score sheet, ${label}`}>Open score sheet</ActionLink>;
    case "draft":
    case "reopened":
      return <ActionLink to={to} variant={quiet ?? "primary"} aria-label={`Continue score sheet, ${label}`}>Continue</ActionLink>;
    case "submitted":
      return <ActionLink to={to} variant={quiet ?? "secondary"} aria-label={`View sheet, ${label}`}>View sheet</ActionLink>;
  }
}

function stateCell(check: HomeCheckOut) {
  switch (check.sheet_state) {
    case "not_started": return <IconChip icon="clock">Not started</IconChip>;
    case "draft": return <IconChip icon="pencil" tone="info">Started, not submitted</IconChip>;
    case "reopened": return <StatusChip tone="warning" icon="clock">Reopened by the instructor</StatusChip>;
    case "submitted": return <StatusChip tone="success">Submitted</StatusChip>;
  }
}

export function PanelistHomePage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("My score sheets - VERIDICAL", headingRef);
  const home = usePanelHome();
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");

  const header = <PageHeader title="My score sheets" headingRef={headingRef} purpose={<p>Manuscripts the instructor assigned to you.</p>} />;

  if (home.isPending) {
    return <div className="signal-route signal-page-flow">{header}<Panel><Skeleton label="Loading your score sheets" lines={4} /></Panel></div>;
  }
  if (home.isError) {
    return (
      <div className="signal-route signal-page-flow">
        {header}
        <Alert title="Your score sheets could not be loaded" tone="error" role="alert">
          <p>Your work has not changed.</p>
          <Button variant="secondary" onClick={() => { void home.refetch(); }}>Try again</Button>
        </Alert>
      </div>
    );
  }

  const rows = latestRows(home.data.items);
  // Counted over the latest checks, the ones the instructor compares.
  const toScore = rows.filter((row) => row.check.sheet_state !== "submitted").length;
  const submittedCount = rows.length - toScore;
  // With nothing left to score the page opens on what was submitted, instead
  // of an empty tab; a tab picked on purpose is kept.
  const tab: HomeTab = asked === "submitted" || (asked !== "to_score" && toScore === 0 && submittedCount > 0) ? "submitted" : "to_score";
  const shown = rows.filter((row) => (tab === "submitted") === (row.check.sheet_state === "submitted"));

  function selectTab(next: HomeTab) {
    const nextParams = new URLSearchParams(params);
    nextParams.set("tab", next);
    setParams(nextParams);
  }

  return (
    <div className="signal-route signal-page-flow">
      {header}
      <div className="signal-panel-home__tiles">
        <StatTile label="To score" value={toScore} unit={toScore === 1 ? "score sheet" : "score sheets"} />
        <StatTile label="Submitted" value={submittedCount} unit={submittedCount === 1 ? "score sheet" : "score sheets"} />
      </div>
      <Tabs
        tabs={[{ id: "to_score", label: "To score", count: toScore }, { id: "submitted", label: "Submitted", count: submittedCount }]}
        value={tab}
        onChange={selectTab}
        label="Score sheets"
        idPrefix={TABS_ID}
      />
      <Disclosure summary="Which check is shown">
        <p className="signal-field-hint">Each manuscript shows its latest check. That is the one the instructor compares; earlier checks are listed under it.</p>
      </Disclosure>
      <div {...tabPanelProps(TABS_ID, tab)}>
        {shown.length === 0 ? (
          <Panel flow="none">
            {tab === "to_score"
              ? submittedCount > 0
                ? <EmptyState title="Everything is scored" action={<Button variant="secondary" onClick={() => selectTab("submitted")}>Show submitted sheets ({submittedCount})</Button>}>
                  <p>You have submitted every score sheet assigned to you. Submitted sheets are under Submitted.</p>
                </EmptyState>
                : <EmptyState title="Nothing to score yet"><p>The instructor assigns manuscripts to you. Check back later or ask the instructor.</p></EmptyState>
              : <EmptyState title="No submitted score sheets"><p>You have not submitted a score sheet yet.</p></EmptyState>}
          </Panel>
        ) : (
          <Panel flush>
            <div className="signal-points-table__scroll" role="region" aria-label="Your score sheets" tabIndex={0}>
              <table className="signal-points-table signal-panel-table">
                <caption className="signal-visually-hidden">{tab === "to_score" ? "Score sheets to score" : "Submitted score sheets"}</caption>
                <thead>
                  <tr>
                    <th scope="col">Manuscript</th>
                    <th scope="col">Your score sheet</th>
                    <th scope="col" className="signal-panel-table__wide-only">Check finished</th>
                    <th scope="col"><span className="signal-visually-hidden">Action</span></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <tr key={row.check.check_run_id}>
                      <th scope="row">
                        <span className="signal-panel-table__primary">{groupDisplayName(row.group.group_name)}</span>
                        <span className="signal-panel-table__detail">{row.check.manuscript_original_filename ?? row.group.group_title ?? "Manuscript"} · Check {row.check.check_run_id}</span>
                        <EarlierChecks row={row} />
                      </th>
                      <td>{stateCell(row.check)}</td>
                      <td className="signal-panel-table__wide-only">{row.check.finished_at ? formatDate(row.check.finished_at) : "Not recorded"}</td>
                      <td>{rowAction(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
