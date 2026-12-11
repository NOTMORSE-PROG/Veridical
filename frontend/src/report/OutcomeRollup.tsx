// Screen 4h (V-108, backend V-101, D-038 addendum): the applied rubrics'
// points regrouped by Student Outcome. A share of possible points, labelled
// from the server, never a pass or fail per outcome and never the readiness
// band. The check keeps its own copy of the tags; the owner can refresh it.
import { useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { OutcomeRollupRow, ReportOut } from "../api/types";
import { formatDateTime } from "../domain/localDate";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { Disclosure } from "../ui/Disclosure";
import { MeterBar } from "../ui/MeterBar";
import { Panel } from "../ui/Panel";
import { PointsBar, PointsBarKey } from "./ReportVisuals";
import { pointsBar, pointsText, suggestedBasis } from "./reportVisualData";
import { formatPoints, wholeOutOf100 } from "../rubric/rubricFacts";
import { useRefreshOutcomeTags } from "../outcomes/useOutcomes";

function groupBySet(rows: readonly OutcomeRollupRow[]): { id: number; title: string; rows: OutcomeRollupRow[] }[] {
  const groups = new Map<number, { id: number; title: string; rows: OutcomeRollupRow[] }>();
  for (const row of rows) {
    const group = groups.get(row.so_set_id) ?? { id: row.so_set_id, title: row.so_set_title, rows: [] };
    group.rows.push(row);
    groups.set(row.so_set_id, group);
  }
  return [...groups.values()];
}

// "4 criteria tagged, 3 with levels: 1 confirmed, 1 proposed": what the tag
// count covers, in the words the readiness line uses. Confirmed is a level a
// person stands behind; proposed is one the system suggested.
function criteriaCell(row: OutcomeRollupRow): string {
  const tagged = `${row.n_criteria} ${row.n_criteria === 1 ? "criterion" : "criteria"} tagged`;
  if (row.n_levelled === 0) return `${tagged}, none with levels`;
  if (row.n_confirmed === undefined) return `${tagged}, ${row.n_levelled} with levels, ${row.n_decided} of those with a level`;
  const proposed = Math.max(row.n_decided - row.n_confirmed, 0);
  return `${tagged}, ${row.n_levelled} with levels: ${row.n_confirmed} confirmed, ${proposed} proposed`;
}

function OutcomeTable({ title, rows, showCaption }: { title: string; rows: OutcomeRollupRow[]; showCaption: boolean }) {
  const shareLabel = rows.find((row) => row.rating_percent_label)?.rating_percent_label || "Share of possible points";
  return (
    <div className="signal-points-table__scroll" role="region" aria-label={`Student Outcomes, ${title}`} tabIndex={0}>
      <table className="signal-points-table signal-outcome-table">
        <caption className={showCaption ? "signal-points-table__caption" : "signal-visually-hidden"}>{title}</caption>
        <thead>
          <tr>
            <th scope="col">Outcome</th>
            <th scope="col">Points</th>
            <th scope="col">{shareLabel}</th>
            <th scope="col">Whose grades</th>
            <th scope="col">Criteria</th>
            <th scope="col">From rubrics</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const hasScale = row.achieved_points !== null && row.max_points !== null;
            return (
              <tr key={`${row.so_set_id}-${row.code}`}>
                <th scope="row" className="signal-points-table__criterion">
                  <strong>{row.code}</strong>
                  <span>{row.title}</span>
                </th>
                <td>
                  {hasScale ? <>
                    <span>{suggestedBasis(row.rating_basis) ? "Suggested " : ""}{formatPoints(row.achieved_points!)} of {formatPoints(row.max_points!)}</span>
                    <MeterBar value={row.achieved_points!} max={row.max_points!} slim />
                  </> : "No points scale"}
                </td>
                <td>{row.rating_percent !== null ? wholeOutOf100(row.rating_percent) : "Not shown"}</td>
                <td>{row.rating_basis_label ?? "No grades yet"}</td>
                <td>{criteriaCell(row)}</td>
                <td>
                  <ul className="signal-outcome-table__rubrics">
                    {row.contributing_rubrics.map((rubric) => (
                      <li key={rubric.position}>{rubric.title}{rubric.counts_toward_readiness ? "" : " (reported only)"}</li>
                    ))}
                  </ul>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** One bar per outcome: the points it gathered against the points possible.
 * No pass mark is drawn, because an outcome carries none. */
function OutcomeBars({ title, rows, showTitle }: { title: string; rows: OutcomeRollupRow[]; showTitle: boolean }) {
  const shareLabel = rows.find((row) => row.rating_percent_label)?.rating_percent_label || "Share of possible points";
  return (
    <div className="signal-rv-outcomes">
      {showTitle && <h3 className="signal-rv-outcomes__set">{title}</h3>}
      <ul className="signal-rv-outcome-list" aria-label={`Student Outcomes, ${title}`}>
        {rows.map((row) => {
          const hasScale = row.achieved_points !== null && row.max_points !== null && row.max_points > 0;
          const basis = suggestedBasis(row.rating_basis) ? "suggested" : "recorded";
          return (
            <li key={`${row.so_set_id}-${row.code}`} className="signal-rv-outcome">
              <span className="signal-rv-outcome__name">
                <strong className="signal-rv-outcome__code">{row.code}</strong>
                <span>{row.title}</span>
              </span>
              {hasScale ? <span className="signal-rv-outcome__bar">
                <PointsBar model={pointsBar(row.achieved_points!, row.max_points!, null, basis)} slim />
                <PointsBarKey basis={basis} points={pointsText(row.achieved_points!, row.max_points!, basis)} />
              </span> : <span className="signal-rv-outcome__bar signal-field-hint">No points scale</span>}
              <span className="signal-rv-outcome__share">
                {row.rating_percent !== null && <><span className="signal-visually-hidden">{shareLabel}: </span>{wholeOutOf100(row.rating_percent)}</>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RefreshTags({ report }: { report: ReportOut }) {
  const refresh = useRefreshOutcomeTags(report.check_run_id);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string>();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const decided = Boolean(report.decision);

  function run(confirmAfterDecision: boolean) {
    setDone(undefined);
    refresh.mutate(confirmAfterDecision, {
      onSuccess: (out) => {
        setConfirming(false);
        setDone(`Outcome tags refreshed. ${out.rows_after} ${out.rows_after === 1 ? "tag applies" : "tags apply"} to this check now, ${out.rows_before} before.`);
      },
      onError: (error) => {
        // The decision may have been recorded in another tab since this loaded.
        if (error instanceof ApiError && error.code === "outcome_tags_after_decision") setConfirming(true);
      },
    });
  }

  return (
    <div className="signal-copy-flow">
      <div className="signal-control-cluster">
        <Button ref={buttonRef} variant="secondary" busy={refresh.isPending && !confirming}
          onClick={() => (decided ? setConfirming(true) : run(false))}>Refresh outcome tags</Button>
        <p className="signal-field-hint">
          {report.so_tags_refreshed_at ? `This check's tags were last refreshed ${formatDateTime(report.so_tags_refreshed_at)}.` : "This check keeps the tags it started with."}
        </p>
      </div>
      <p role="status" aria-live="polite" className={done ? undefined : "signal-visually-hidden"}>{done ?? ""}</p>
      {refresh.isError && !confirming && (
        <Alert title="The tags could not be refreshed" tone="error" role="alert">
          {refresh.error instanceof ApiError ? refresh.error.message : "Nothing changed. Try again."}
        </Alert>
      )}
      {confirming && (
        <Dialog
          title="Refresh outcome tags after the decision?"
          initialFocus="safe-action"
          onClose={refresh.isPending ? undefined : () => { setConfirming(false); refresh.reset(); }}
          fallbackFocusRef={buttonRef}
          actions={<>
            <Button variant="secondary" disabled={refresh.isPending} onClick={() => { setConfirming(false); refresh.reset(); }}>Keep current tags</Button>
            <Button variant="primary" busy={refresh.isPending} onClick={() => run(true)}>Refresh tags</Button>
          </>}
        >
          <div className="signal-dialog-copy">
            <p>The final decision for this check is already recorded. Refreshing replaces this check's copy of the Student Outcome tags with today's tags, so the outcome rows change.</p>
            <p>The report will say that the tags were refreshed after the decision. The decision itself does not change.</p>
            {refresh.isError && !(refresh.error instanceof ApiError && refresh.error.code === "outcome_tags_after_decision") && (
              <Alert title="The tags could not be refreshed" tone="error" role="alert">
                {refresh.error instanceof ApiError ? refresh.error.message : "Nothing changed. Try again."}
              </Alert>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function OutcomeRollup({ report, canRefresh = true }: { report: ReportOut; canRefresh?: boolean }) {
  const rows = report.so_rollup ?? [];
  const untagged = report.so_untagged_criteria ?? 0;
  const groups = groupBySet(rows);
  const reportedOnly = rows.flatMap((row) => row.reported_only_note ? [row.reported_only_note] : []);
  const presentation = rows.filter((row) => row.pending_presentation_points > 0);
  const noteCount = reportedOnly.length + presentation.length + (untagged > 0 ? 1 : 0) + (report.so_rollup_note ? 1 : 0);
  return (
    <Panel title="Student Outcomes" headingLevel={2} headingId="student-outcomes-heading" flow="group" className="signal-outcome-rollup">
      <p className="signal-field-hint">The applied rubrics' own points, grouped by the Student Outcome each criterion is tagged with; not the readiness band.</p>
      {report.so_tags_refreshed_note && <Alert title="Tags refreshed after the decision" tone="info">{report.so_tags_refreshed_note}</Alert>}
      {rows.length === 0 ? (
        <EmptyState title="No outcome tags in this check" action={<ActionLink to="/rubric" variant="secondary">Open Rubrics</ActionLink>}>
          <p>No criterion in these rubrics has an outcome tag. Tag criteria on the Rubrics screen, then refresh this check's tags.</p>
        </EmptyState>
      ) : (
        <>
          {groups.map((group) => <OutcomeBars key={group.id} title={group.title} rows={group.rows} showTitle={groups.length > 1} />)}
          {/* Every number behind the bars, and what the bars leave out. */}
          <Disclosure summary="View as table" className="signal-rv-outcome-table">
            <div className="signal-group-flow">
              {groups.map((group) => <OutcomeTable key={group.id} title={group.title} rows={group.rows} showCaption={groups.length > 1} />)}
            </div>
          </Disclosure>
          {noteCount > 0 && (
            <Disclosure summary={`Notes on these points (${noteCount})`}>
              <ul className="signal-outcome-rollup__notes">
                {reportedOnly.map((note) => <li key={note}>{note}</li>)}
                {presentation.map((row) => (
                  <li key={`presentation-${row.so_set_id}-${row.code}`}>
                    {row.code} ({row.so_set_title}): {formatPoints(row.pending_presentation_points)} presentation points are scored by the panel at the defense and are not part of this share.
                  </li>
                ))}
                {untagged > 0 && <li>{untagged} {untagged === 1 ? "criterion has" : "criteria have"} no outcome tag and {untagged === 1 ? "is" : "are"} not counted here.</li>}
                {report.so_rollup_note && <li>{report.so_rollup_note}</li>}
              </ul>
            </Disclosure>
          )}
        </>
      )}
      {canRefresh && <RefreshTags report={report} />}
    </Panel>
  );
}
