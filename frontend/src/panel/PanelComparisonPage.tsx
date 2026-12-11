// Panel comparison (/panel/checks/:checkRunId, V-109, spec 4.15; backend
// V-103). The instructor reads, per rubric and criterion, the AI proposal,
// their own recorded level and each panelist's submitted level side by side,
// with the server's mean, spread and disagreement flag. Rubric points only
// (D-038): no readiness band and no percentage appear here.
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError } from "../api/client";
import type { ComparisonCriterionOut, ComparisonPanelistOut, ComparisonSectionOut, PanelChairOut, ResultRecordOut } from "../api/types";
import { buildProcessSteps, panelProcessFacts } from "../domain/processSteps";
import { formatDateTime } from "../domain/localDate";
import { DECISION_LABEL } from "../domain/decisionTone";
import { PANEL_STATUS_COPY, resultByline } from "../domain/panelStatus";
import { groupDisplayName } from "../domain/manuscriptLabel";
import { useReport } from "../report/useReport";
import { workspaceStepPath } from "../report/reviewStep";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { DotStrip } from "../ui/charts";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { SignalIcon } from "../ui/icons";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { ProcessStepper } from "../ui/ProcessStepper";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/StatusChip";
import { Disclosure } from "../ui/Disclosure";
import { cx } from "../ui/cx";
import { Avatar, IconChip, PassMarkTrack, SetupIcon } from "../ui/SetupVisuals";
import { ratingOutOf100, SHEET_STATE_LOOK } from "./panelVisuals";
import {
  type AgreementLook, agreementLook, commentCounts, comparisonCsv, dotStripLevels, entryFor, isChanged, isIn, isUnsureProposal, passBars, submittedCount, totalFor,
  UNSURE_COLUMN_NOTE, UNSURE_COLUMN_SHORT,
} from "./comparisonView";
import { passMarkText } from "../rubric/rubricFacts";
import { plural, points, SHEET_STATE_WORD, uniqueInitials } from "./panelWords";
import { useComments } from "./comments/useComments";
import { usePanelComparison, useReopenSheet } from "./usePanel";

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function PanelComparisonPage() {
  const { checkRunId } = useParams<{ checkRunId: string }>();
  const id = Number(checkRunId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Panel comparison - VERIDICAL", headingRef);
  const comparison = usePanelComparison(id);
  const report = useReport(id);
  const comments = useComments("instructor", id);
  // The instructor reads every comment on the manuscript in the review's Comments tab.
  const commentsPath = `/report/${id}/document?comments=1&pane=review`;
  const [rubricId, setRubricId] = useState<number | null>(null);
  const [onlyDisagreement, setOnlyDisagreement] = useState(false);
  const [reopening, setReopening] = useState<ComparisonPanelistOut | null>(null);
  const [status, setStatus] = useState("");
  const ids = useId();

  const data = comparison.data;
  const counts = data ? submittedCount(data) : null;
  const rawGroupName = data?.group_name ?? report.data?.manuscript_group_label ?? null;
  const groupName = rawGroupName === null ? null : groupDisplayName(rawGroupName);
  const fileName = report.data?.manuscript_original_filename;
  const section = data?.sections.find((item) => item.rubric_id === rubricId) ?? data?.sections[0];

  const header = (
    <PageHeader
      title="Panel comparison"
      headingRef={headingRef}
      breadcrumb={[<Link key="m" to="/dashboard">Manuscripts</Link>, <span key="g">{groupName ?? `Check ${id}`}</span>]}
      meta={<p className="signal-field-hint">
        {[fileName, `Check ${id}`, counts && `${counts.submitted} of ${counts.onPanel} score sheets submitted`].filter(Boolean).join(" · ")}
      </p>}
      actions={<>
        <ActionLink to={`/report/${id}/document`} variant="secondary">Open review</ActionLink>
        {comments.data && comments.data.total > 0 && (
          <ActionLink to={commentsPath} variant="secondary">Read comments ({comments.data.total})</ActionLink>
        )}
        {data && section && <Button variant="secondary" onClick={() => download(`panel-comparison-check-${id}.csv`, comparisonCsv(section, data.panelists, data.disagreement_spread_fraction))}>Export table</Button>}
      </>}
    />
  );

  const stepper = report.data && (
    <Panel label="Where this manuscript stands" flow="none">
      <ProcessStepper density="full" steps={buildProcessSteps({
        rubric: { confirmed: true, href: "/rubric" },
        manuscript: { state: "ready", href: "/dashboard" },
        check: { status: "done", href: `/checks/${id}` },
        review: { href: `/report/${id}/document` },
        panel: panelProcessFacts(report.data.panel_summary, id),
        result: { decision: data?.result?.decision ?? report.data.decision, href: (data?.result?.decision ?? report.data.decision) ? `/report/${id}` : workspaceStepPath(id, "decision") },
      })} />
    </Panel>
  );

  if (comparison.isPending) {
    return <div className="signal-route signal-page-flow">{header}<Panel><Skeleton label="Loading the comparison" lines={6} /></Panel></div>;
  }
  if (comparison.isError || !data) {
    const unfinished = comparison.error instanceof ApiError && comparison.error.status === 409;
    return (
      <div className="signal-route signal-page-flow">
        {header}
        <Alert title={unfinished ? "This check has not finished yet" : "The comparison could not be loaded"} tone={unfinished ? "info" : "error"} role="alert">
          <p>{unfinished ? "Score sheets open when the check has finished." : comparison.error instanceof ApiError && comparison.error.status === 404 ? "No check is recorded at this address, or it belongs to another account." : "Your work has not changed."}</p>
          {!unfinished && <Button variant="secondary" onClick={() => { void comparison.refetch(); }}>Try again</Button>}
        </Alert>
      </div>
    );
  }

  if (data.panelists.length === 0) {
    return (
      <div className="signal-route signal-page-flow">
        {header}
        {stepper}
        <Panel flow="none">
          <EmptyState title="No panelists are assigned to this group" action={<ActionLink to="/panel" variant="secondary">Open Panel</ActionLink>}>
            <p>Assign panelists to {groupName ?? "this group"} on the Panel page. Their score sheets appear here once they submit.</p>
          </EmptyState>
        </Panel>
      </div>
    );
  }

  const columns = data.panelists;
  const criteria = section ? section.criteria.filter((criterion) => !onlyDisagreement || criterion.disagreement) : [];

  return (
    <div className="signal-route signal-page-flow signal-panel-comparison">
      {header}
      {stepper}
      <p role="status" aria-live="polite" className={status ? "signal-field-hint" : "signal-visually-hidden"}>{status}</p>
      <ChairAndResult chair={data.chair} result={data.result ?? null} />
      {counts && counts.submitted === 0 && <Alert title="No score sheet has been submitted yet" tone="info"><p>Every panelist column reads "Not in yet" until that panelist submits.</p></Alert>}
      <div className="signal-panel-comparison__controls">
        {data.sections.length > 1 && (
          <div className="signal-field">
            <label htmlFor={`${ids}-rubric`}>Rubric</label>
            <select id={`${ids}-rubric`} className="signal-input signal-input--auto" value={section?.rubric_id} onChange={(event) => setRubricId(Number(event.target.value))}>
              {data.sections.map((item) => <option key={item.rubric_id} value={item.rubric_id}>{item.title}</option>)}
            </select>
          </div>
        )}
        <label className="signal-check-row">
          <input type="checkbox" checked={onlyDisagreement} onChange={(event) => setOnlyDisagreement(event.target.checked)} />
          <span>Show only where panelists disagree</span>
        </label>
      </div>
      {section && <PassMarkBars section={section} columns={columns} counts={counts} />}
      {section && <ComparisonTable section={section} criteria={criteria} columns={columns} fraction={data.disagreement_spread_fraction}
        comments={comments.data ? commentCounts(comments.data.items) : null} commentsPath={commentsPath} onReopen={setReopening}
        reopenBlocked={data.result ? RESULT_LOCK_REASON : undefined} />}
      <Disclosure summary="How to read this table">
        <div className="signal-copy-flow signal-field-hint">
          {criteria.some(isUnsureProposal) && <p>{UNSURE_COLUMN_NOTE}</p>}
          <p><SignalIcon name="pencil" size={16} /> Changed from the suggestion. Select the cell to read the reason.</p>
          {counts && <p>The mean uses submitted sheets only ({counts.submitted} of {counts.onPanel}). A sheet of someone no longer on the panel is listed but left out of every mean.</p>}
          <p>Disagreement means the submitted points are further apart than the review rule allows: {points(data.disagreement_spread_fraction * 4)} {data.disagreement_spread_fraction * 4 === 1 ? "point" : "points"} for every 4 points the criterion is worth. Each row names its own limit.</p>
        </div>
      </Disclosure>
      {reopening && (
        <ReopenDialog checkRunId={id} panelist={reopening} onClose={() => setReopening(null)}
          onDone={() => { setStatus(`${reopening.display_name}'s score sheet was reopened.`); setReopening(null); }} />
      )}
    </div>
  );
}

function ComparisonTable({ section, criteria, columns, fraction, comments, commentsPath, onReopen, reopenBlocked }: {
  section: ComparisonSectionOut;
  criteria: ComparisonCriterionOut[];
  columns: ComparisonPanelistOut[];
  fraction: number;
  // Comments per author account, or null while they are not known.
  comments: ReadonlyMap<number, number> | null;
  commentsPath: string;
  onReopen: (panelist: ComparisonPanelistOut) => void;
  // Why no sheet can be reopened now; the sheets are locked while a result stands.
  reopenBlocked?: string;
}) {
  const [openCell, setOpenCell] = useState<string | null>(null);
  const initials = uniqueInitials(columns.map((panelist) => panelist.display_name));
  const rowIds = useId();
  // A sheet that has not started has no sheet id, and a removed account no
  // panelist id, so a column's key carries its position as well.
  const keys = columns.map((panelist, column) => `${column}-${panelist.panelist_id ?? "none"}-${panelist.sheet_id ?? "none"}`);
  const { ref: scrollRef, overflows } = useOverflowsSideways<HTMLDivElement>(columns.length);
  const scrollNoteId = `${rowIds}-scroll-note`;
  return (
    <Panel flush title={section.title} headingLevel={2}>
      {criteria.some(isUnsureProposal) && <p className="signal-field-hint signal-comparison-note">{UNSURE_COLUMN_SHORT}</p>}
      {overflows && (
        <p id={scrollNoteId} className="signal-comparison-scroll-note">
          <SignalIcon name="chevron-left" size={16} />
          More columns: scroll sideways, or focus the table and use the arrow keys
          <SignalIcon name="chevron-right" size={16} />
        </p>
      )}
      {/* Focusable so a keyboard can scroll it; its label names it for that. */}
      <div ref={scrollRef} className="signal-points-table__scroll signal-comparison-scroll" role="region" aria-label="Panel comparison table"
        aria-describedby={overflows ? scrollNoteId : undefined} data-overflow={overflows ? "true" : undefined} tabIndex={0}>
        <table className="signal-points-table signal-comparison-table">
          <caption className="signal-visually-hidden">Panel comparison for {section.title}</caption>
          <thead>
            <tr>
              <th scope="col" className="signal-comparison-table__sticky">Criterion and agreement</th>
              <th scope="col"><SignalIcon name="info" size={16} /> AI suggestion</th>
              {columns.map((panelist, column) => {
                const count = panelist.panelist_id === null || comments === null ? null : comments.get(panelist.panelist_id) ?? 0;
                return (
                  <th key={keys[column]} scope="col" className={isIn(panelist) ? undefined : "signal-comparison-table__out"}>
                    <span className="signal-comparison-table__name" title={panelist.display_name}>
                      <span className="signal-vis-person"><Avatar initials={initials[column]} />{panelist.display_name}</span>
                    </span>
                    {/* A reopened sheet was submitted once and is back with its
                        panelist: a chip says so, so the column does not read
                        like a sheet that was never started. */}
                    {panelist.state === "reopened" && <span className="signal-comparison-table__state"><ReopenedChip /></span>}
                    <span className="signal-panel-table__detail">
                      {panelist.state === "reopened" ? "Back with the panelist" : SHEET_STATE_WORD[panelist.state]}{!panelist.on_panel ? ", not on the panel" : ""}
                      {panelist.submitted_at ? `, ${formatDateTime(panelist.submitted_at)}` : ""}
                    </span>
                    {count !== null && (count > 0
                      ? <Link to={`${commentsPath}&author=${panelist.panelist_id}`} className="signal-comparison-table__comments" aria-label={`${plural(count, "comment", "comments")} by ${panelist.display_name}, open the comments`}>
                        <SetupIcon name="pencil" size={14} />{plural(count, "comment", "comments")}
                      </Link>
                      : <span className="signal-panel-table__detail">No comments</span>)}
                  </th>
                );
              })}
              <th scope="col" className="signal-comparison-table__mean">Mean</th>
            </tr>
          </thead>
          <tbody>
            {criteria.length === 0 && (
              <tr><td colSpan={columns.length + 3}>No criterion in this rubric has panelists disagreeing.</td></tr>
            )}
            {criteria.map((criterion, index) => {
              const levels = dotStripLevels(criterion, columns);
              const look = agreementLook(criterion, fraction);
              const headerId = `${rowIds}-criterion-${criterion.criterion_id}`;
              const rowClass = criterion.disagreement ? "signal-comparison-table__row--disagree" : undefined;
              // Two rows per criterion: the row header holds only the criterion,
              // so a screen reader repeats a few words per cell rather than the
              // whole agreement picture. The agreement sits in a second row of
              // the same sticky column, right under it, and every other cell
              // spans both rows.
              return (
                <Fragment key={criterion.criterion_id}>
                  <tr className={cx(rowClass, "signal-comparison-table__criterion-row")}>
                    <th scope="row" id={headerId} className="signal-comparison-table__sticky signal-points-table__criterion">
                      <span className="signal-comparison-table__criterion">{index + 1}. {criterion.text}</span>
                    </th>
                    <td rowSpan={2}>{criterion.ai_proposal ? <>
                      <span>{criterion.ai_proposal.level_name}, {points(criterion.ai_proposal.points)}</span>
                      {isUnsureProposal(criterion) && <StatusChip tone="warning">Not sure</StatusChip>}
                    </> : "None"}</td>
                    {columns.map((panelist, column) => {
                      const key = `${criterion.criterion_id}-${keys[column]}`;
                      if (!isIn(panelist)) return <td key={key} rowSpan={2} className="signal-comparison-table__out">{notInWords(panelist)}</td>;
                      const entry = entryFor(criterion, panelist);
                      if (!entry?.level_name) return <td key={key} rowSpan={2}>Not scored</td>;
                      const text = `${entry.level_name}, ${points(entry.points ?? 0)}`;
                      if (!isChanged(criterion, entry)) return <td key={key} rowSpan={2}>{text}</td>;
                      const open = openCell === key;
                      return (
                        <td key={key} rowSpan={2}>
                          <button type="button" className="signal-comparison-cell" aria-expanded={open} onClick={() => setOpenCell(open ? null : key)}>
                            <SignalIcon name="pencil" size={16} />
                            <span>{text}</span>
                            <span className="signal-visually-hidden">, changed from the suggestion</span>
                          </button>
                          {open && (
                            <div className="signal-comparison-cell__reason">
                              <p>Changed from {criterion.ai_proposal?.level_name} to {entry.level_name}.</p>
                              <p>{entry.override_reason || "No reason was recorded."}</p>
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td rowSpan={2} className="signal-comparison-table__number signal-comparison-table__mean">{criterion.mean_points === null ? "None yet" : points(criterion.mean_points)}</td>
                  </tr>
                  <tr className={cx(rowClass, "signal-comparison-table__agreement-row")}>
                    <td headers={headerId} className="signal-comparison-table__sticky signal-points-table__criterion">
                      {criterion.scope === "presentation" && <StatusChip tone="neutral" icon="panel">Presentation</StatusChip>}
                      <span className="signal-comparison-agreement" data-kind={look.kind}>
                        <AgreementChip look={look} />
                        {look.detail && <span className="signal-comparison-agreement__detail">{look.detail}</span>}
                      </span>
                      {levels.length > 0 && criterion.n_submitted > 0 && (
                        <DotStrip
                          className="signal-comparison-table__dots"
                          levels={levels}
                          marks={columns.flatMap((panelist, column) => {
                            if (!isIn(panelist) || !panelist.on_panel) return [];
                            const entry = entryFor(criterion, panelist);
                            return entry?.level_name ? [{ initials: initials[column], name: panelist.display_name, level: entry.level_name }] : [];
                          })}
                          suggested={criterion.ai_proposal?.level_name}
                          showLegend={false}
                        />
                      )}
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="signal-comparison-table__sticky">Points</th>
              <td />
              {columns.map((panelist, column) => {
                const total = totalFor(section, panelist);
                // Only the number keeps to one line; the reopen action under it may wrap.
                return <td key={`total-${keys[column]}`} className={isIn(panelist) ? undefined : "signal-comparison-table__out"}>
                  {isIn(panelist) && total ? <span className="signal-comparison-table__number">{points(total.total_points)} of {points(total.max_points)}</span> : notInWords(panelist)}
                  {/* The sheet's own action sits with its totals, not in the column head. */}
                  {isIn(panelist) && panelist.on_panel && panelist.panelist_id !== null && panelist.sheet_id !== null && (
                    <div>
                      <Button variant="quiet" onClick={() => onReopen(panelist)} disabled={Boolean(reopenBlocked)}
                        aria-label={`Let ${panelist.display_name} revise their sheet`}
                        aria-describedby={reopenBlocked ? `reopen-blocked-${section.rubric_id}` : undefined}>Let them revise</Button>
                      {reopenBlocked && column === 0 && <p id={`reopen-blocked-${section.rubric_id}`} className="signal-field-hint">{reopenBlocked}</p>}
                    </div>
                  )}
                </td>;
              })}
              <td className="signal-comparison-table__number signal-comparison-table__mean">{section.panel_mean_total === null ? "None yet" : `${points(section.panel_mean_total)} of ${points(section.max_points)}`}</td>
            </tr>
            <tr>
              <th scope="row" className="signal-comparison-table__sticky">{passMarkText(section.pass_mark, section.max_points)}</th>
              <td />
              {columns.map((panelist, column) => {
                const met = totalFor(section, panelist)?.meets_pass_mark;
                return <td key={`pass-${keys[column]}`}>
                  {!isIn(panelist) || met === null || met === undefined ? "" : <PassChip met={met} />}
                </td>;
              })}
              <td className="signal-comparison-table__mean">{section.meets_pass_mark_by_panel_mean === null ? "Waiting for every sheet" : <PassChip met={section.meets_pass_mark_by_panel_mean} />}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Panel>
  );
}

/** A cell of a sheet that is not in. A reopened one says so, since it was
 * submitted once and its panelist is changing it. */
function notInWords(panelist: ComparisonPanelistOut): string {
  return panelist.state === "reopened" ? "Reopened, not in yet" : "Not in yet";
}

const RESULT_LOCK_REASON = "A result is recorded, so a sheet cannot be reopened for revision. The chair reopens the result first.";

/** Who the group's chair is and what they recorded, read only. */
function ChairAndResult({ chair, result }: { chair?: PanelChairOut | null; result: ResultRecordOut | null }) {
  return (
    <Panel title="Chair and result" headingLevel={2} className="signal-panel-comparison__chair">
      <p className="signal-vis-chips">
        {chair
          ? <IconChip icon={chair.deactivated ? "warning" : "check"} tone={chair.deactivated ? "warning" : "success"}>Chair: {chair.display_name}{chair.deactivated ? " (account switched off)" : ""}</IconChip>
          : <IconChip icon="clock">{PANEL_STATUS_COPY.noChair}</IconChip>}
        {result
          ? <IconChip icon="check" tone="success">Result: {DECISION_LABEL[result.decision]}</IconChip>
          : <IconChip icon="clock">{PANEL_STATUS_COPY.noResult}</IconChip>}
      </p>
      {result && <p className="signal-field-hint">{resultByline(result)}{result.recorded_at ? `, ${formatDateTime(result.recorded_at)}` : ""}</p>}
    </Panel>
  );
}

function ReopenedChip() {
  const look = SHEET_STATE_LOOK.reopened;
  return <IconChip icon={look.icon} tone={look.tone}>{SHEET_STATE_WORD.reopened}</IconChip>;
}

/** Whether a scroll box is wider inside than it shows, kept up to date as the
 * window or the table changes size. */
function useOverflowsSideways<T extends HTMLElement>(contentKey: unknown) {
  const ref = useRef<T>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => setOverflows(box.scrollWidth > box.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [contentKey]);
  return { ref, overflows };
}

/** The agreement word with its own icon, so it never rests on colour. */
function AgreementChip({ look }: { look: AgreementLook }) {
  switch (look.kind) {
    case "disagree": return <IconChip icon="warning" tone="warning">{look.word}</IconChip>;
    case "within": return <IconChip icon="minus">{look.word}</IconChip>;
    case "same": return <IconChip icon="check" tone="success">{look.word}</IconChip>;
    case "waiting": return <IconChip icon="clock">{look.word}</IconChip>;
  }
}

/** Each sheet's points and the panel mean on the scale of 100, beside the
 * rubric's pass mark, so who is above and below it is seen before the table
 * is read. Every bar's numbers are printed beside it. */
function PassMarkBars({ section, columns, counts }: {
  section: ComparisonSectionOut;
  columns: ComparisonPanelistOut[];
  counts: { submitted: number; onPanel: number } | null;
}) {
  const bars = passBars(section, columns);
  const initials = uniqueInitials(columns.map((panelist) => panelist.display_name));
  // A mean of only some of the sheets can still move, so it is drawn and
  // labelled as provisional until every sheet is in.
  const meanProvisional = section.panel_mean_total !== null && section.meets_pass_mark_by_panel_mean === null;
  return (
    <Panel title="Points against the pass mark" headingLevel={2} count={<span className="signal-field-hint">{passMarkText(section.pass_mark, section.max_points)}</span>}>
      <ul className="signal-vis-pass-bars signal-vis-list">
        {bars.map((bar, index) => (
          <li key={bar.key} className="signal-vis-pass-bars__row">
            <span className="signal-vis-person">
              {index < columns.length ? <Avatar initials={initials[index]} /> : <span className="signal-vis-avatar signal-vis-avatar--more" aria-hidden="true">M</span>}
              <strong>{bar.name}</strong>
              {bar.key === "mean" && meanProvisional && (
                <IconChip icon="clock" tone="warning">
                  {counts ? `Provisional: ${counts.submitted} of ${plural(counts.onPanel, "sheet", "sheets")}` : "Provisional"}
                </IconChip>
              )}
            </span>
            <PassMarkTrack size="sm" passMark={section.pass_mark} endLabel={points(section.max_points)} provisional={bar.key === "mean" && meanProvisional}
              value={bar.points === null ? undefined : ratingOutOf100(bar.points, bar.maxPoints)} text={bar.text} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function PassChip({ met }: { met: boolean }) {
  return met
    ? <span className="signal-score-chip"><SignalIcon name="check" size={16} />Met</span>
    : <span className="signal-score-chip signal-score-chip--below"><SignalIcon name="cross-circle" size={16} />Below</span>;
}

function ReopenDialog({ checkRunId, panelist, onClose, onDone }: { checkRunId: number; panelist: ComparisonPanelistOut; onClose: () => void; onDone: () => void }) {
  const reopen = useReopenSheet(checkRunId);
  return (
    <Dialog
      title={`Reopen ${panelist.display_name}'s score sheet?`}
      onClose={reopen.isPending ? undefined : onClose}
      initialFocus="safe-action"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={reopen.isPending}>Keep it submitted</Button>
        <Button variant="primary" busy={reopen.isPending}
          onClick={() => panelist.sheet_id !== null && reopen.mutate({ sheetId: panelist.sheet_id, revision: panelist.revision ?? 0 }, { onSuccess: onDone })}>
          Reopen this sheet
        </Button>
      </>}
    >
      {reopen.error && <Alert title={reopen.error instanceof ApiError ? reopen.error.message : "The sheet was not reopened. Try again."} tone="error" role="alert" />}
      <ul className="signal-reopen-facts">
        <li><SetupIcon name="check" /><span>{panelist.display_name}'s levels and reasons stay on the sheet. They change what is needed and submit it again.</span></li>
        <li><SetupIcon name="minus" /><span>Until then the sheet is left out of the means and totals.</span></li>
        <li><SetupIcon name="warning" /><span>VERIDICAL does not notify {panelist.display_name}. Tell them yourself; their score sheet list shows it as reopened.</span></li>
      </ul>
      <p className="signal-field-hint">The reopening is recorded in the activity log.</p>
    </Dialog>
  );
}
