// Panelist home (/my-sheets, V-109, spec 4.13; backend V-103). The panelist's
// only destination: the checks the instructor assigned to them, with the
// state of their own score sheet. Nothing here shows the readiness band, the
// instructor's decision or any other panelist.
import { useRef } from "react";
import { useSearchParams } from "react-router";
import type { HomeCheckOut, HomeGroupOut } from "../api/types";
import { formatDate } from "../domain/localDate";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { StatTile } from "../ui/StatTile";
import { StatusChip } from "../ui/StatusChip";
import { Tabs } from "../ui/Tabs";
import { tabPanelProps } from "../ui/tabIds";
import { usePanelHome } from "./usePanel";

type HomeTab = "to_score" | "submitted";
const TABS_ID = "my-sheets-tabs";

interface Row {
  group: HomeGroupOut;
  check: HomeCheckOut;
}

function rowAction(row: Row) {
  const label = `${row.group.group_name}, check ${row.check.check_run_id}`;
  const to = `/my-sheets/${row.check.check_run_id}`;
  switch (row.check.sheet_state) {
    case "not_started":
      return <ActionLink to={to} variant="primary" aria-label={`Open score sheet, ${label}`}>Open score sheet</ActionLink>;
    case "draft":
    case "reopened":
      return <ActionLink to={to} variant="primary" aria-label={`Continue score sheet, ${label}`}>Continue</ActionLink>;
    case "submitted":
      return <ActionLink to={to} variant="secondary" aria-label={`View sheet, ${label}`}>View sheet</ActionLink>;
  }
}

function stateCell(check: HomeCheckOut) {
  switch (check.sheet_state) {
    case "not_started": return <span>Not started</span>;
    case "draft": return <span>Started, not submitted</span>;
    case "reopened": return <StatusChip tone="warning" icon="clock">Reopened by the instructor</StatusChip>;
    case "submitted": return <StatusChip tone="success">Submitted</StatusChip>;
  }
}

export function PanelistHomePage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("My score sheets - VERIDICAL", headingRef);
  const home = usePanelHome();
  const [params, setParams] = useSearchParams();
  const tab: HomeTab = params.get("tab") === "submitted" ? "submitted" : "to_score";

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

  const rows: Row[] = home.data.items.flatMap((group) => group.checks.map((check) => ({ group, check })));
  const shown = rows.filter((row) => (tab === "submitted") === (row.check.sheet_state === "submitted"));

  function selectTab(next: HomeTab) {
    const nextParams = new URLSearchParams(params);
    if (next === "to_score") nextParams.delete("tab"); else nextParams.set("tab", next);
    setParams(nextParams);
  }

  return (
    <div className="signal-route signal-page-flow">
      {header}
      <div className="signal-panel-home__tiles">
        <StatTile label="To score" value={home.data.to_score} unit={home.data.to_score === 1 ? "score sheet" : "score sheets"} />
        <StatTile label="Submitted" value={home.data.submitted} unit={home.data.submitted === 1 ? "score sheet" : "score sheets"} />
      </div>
      <Tabs
        tabs={[{ id: "to_score", label: "To score", count: home.data.to_score }, { id: "submitted", label: "Submitted", count: home.data.submitted }]}
        value={tab}
        onChange={selectTab}
        label="Score sheets"
        idPrefix={TABS_ID}
      />
      <div {...tabPanelProps(TABS_ID, tab)}>
        {shown.length === 0 ? (
          <Panel flow="none">
            {tab === "to_score"
              ? <EmptyState title="Nothing to score yet"><p>The instructor assigns manuscripts to you. Check back later or ask the instructor.</p></EmptyState>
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
                        <span className="signal-panel-table__primary">{row.group.group_name}</span>
                        <span className="signal-panel-table__detail">{row.check.manuscript_original_filename ?? row.group.group_title ?? "Manuscript"} · Check {row.check.check_run_id}</span>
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
