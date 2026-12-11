// Result tab of the panelist desk (V-116), shown to the group's chair only.
// The chair reads everyone's submitted sheets side by side, the panel's
// points against each rubric's pass mark and the system's own reading (a
// suggestion, never the result), then records the group's result. Nothing is
// open before the chair has submitted their own sheet. Once recorded, sheets
// and findings are frozen until the chair reopens it.
import { type FormEvent, forwardRef, useEffect, useId, useRef, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { Decision, PanelistChairComparisonOut, PanelistFlagOut, PanelistReportOut, PanelistResultRecord, PanelSheetOut } from "../api/types";
import { INSTRUCTOR_NOTE_MAX_LENGTH, RESOLUTION_REASON_MIN_LENGTH } from "../config/ui";
import { CHECK_KIND_SHORT_LABEL, humanize } from "../domain/checkKind";
import { DECISION_LABEL, DECISION_TONE } from "../domain/decisionTone";
import { formatDateTime } from "../domain/localDate";
import { passMarkText } from "../rubric/rubricFacts";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Disclosure } from "../ui/Disclosure";
import { ReadinessBand } from "../ui/ReadinessBand";
import { PassMarkTrack } from "../ui/SetupVisuals";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/StatusChip";
import { entryFor, isIn, totalFor } from "../panel/comparisonView";
import { points } from "../panel/panelWords";
import { ratingOutOf100 } from "../panel/panelVisuals";
import { PASS_STATE_LOOK, noteRule, writeRefusal } from "./desk";
import { useChairComparison, useRecordResult, useReopenResult } from "./useDesk";

const DECISION_CHOICES: readonly { decision: Decision; description: string }[] = [
  { decision: "approved", description: "The group may proceed to defense." },
  { decision: "returned", description: "The group revises and the check is run again." },
  { decision: "rejected", description: "The manuscript does not proceed." },
];

const WHY_LOCKED = "Submit your own score sheet first. The chair records the result after their own sheet is in, so it is never recorded on sheets the chair has not scored.";

type ReportSection = PanelistReportOut["report"]["rubric_sections"][number];

function PanelPoints({ sections }: { sections: readonly ReportSection[] }) {
  const shown = sections.filter((section) => typeof section.panel_max_points === "number");
  if (shown.length === 0) return null;
  return (
    <section className="signal-panelist-result__block" aria-labelledby="panelist-result-points">
      <h3 id="panelist-result-points">Panel points</h3>
      <ul className="signal-vis-pass-bars signal-vis-list signal-panelist-points">
        {shown.map((section) => {
          const max = section.panel_max_points ?? 0;
          const mean = section.panel_points ?? null;
          const state = PASS_STATE_LOOK[section.panel_state ?? "waiting"];
          const sheets = section.panel_sheets ?? 0;
          const assigned = section.panel_assigned ?? 0;
          return (
            <li key={section.position} className="signal-vis-pass-bars__row">
              <span className="signal-vis-person"><strong>{section.title}</strong></span>
              <PassMarkTrack size="sm" passMark={section.pass_mark} value={mean === null ? undefined : ratingOutOf100(mean, max)}
                provisional={sheets < assigned}
                text={mean === null ? `No sheet is in yet. ${passMarkText(section.pass_mark, max)}`
                  : `Panel mean ${points(mean)} of ${points(max)} points, from ${sheets} of ${assigned} sheets${sheets < assigned ? " (partial until every sheet is in)" : ""}. ${passMarkText(section.pass_mark, max)}`} />
              <StatusChip tone={state.tone} icon={state.icon}>{state.word}</StatusChip>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What an unsubmitted seat's cell says: opening a sheet is not starting it. */
function seatWord(seat: PanelistChairComparisonOut["panelists"][number]): string {
  if (seat.state === "not_started") return "Not started";
  if (seat.state === "draft" || seat.state === "reopened") return "Draft, not submitted";
  return "Not in yet";
}

function SheetsSideBySide({ comparison }: { comparison: PanelistChairComparisonOut }) {
  const seats = comparison.panelists.filter((seat) => seat.on_panel);
  const missing = seats.filter((seat) => !isIn(seat));
  return (
    <section className="signal-panelist-result__block" aria-labelledby="panelist-result-sheets">
      <h3 id="panelist-result-sheets">Submitted sheets, side by side</h3>
      <p className="signal-field-hint">Only submitted sheets are shown. A draft is never part of this view.</p>
      {comparison.sections.map((section, index) => (
        <Disclosure key={section.rubric_id} defaultOpen={index === 0} summary={section.title}
          summaryLabel={`Sheets for ${section.title}`}>
          <div className="signal-points-table__scroll" role="region" aria-label={`${section.title}, sheets side by side`} tabIndex={0}>
            <table className="signal-points-table signal-panelist-sheets-table">
              <caption className="signal-visually-hidden">{section.title}: each submitted level and its points, by panel member</caption>
              <thead>
                <tr>
                  <th scope="col">Criterion</th>
                  {seats.map((seat) => (
                    <th scope="col" key={seat.sheet_id ?? seat.display_name}>
                      {seat.display_name}
                      {seat.is_chair && <span className="signal-field-hint"> (chair)</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.criteria.map((criterion) => (
                  <tr key={criterion.criterion_id}>
                    <th scope="row">{criterion.text}</th>
                    {seats.map((seat) => {
                      const entry = isIn(seat) ? entryFor(criterion, seat) : null;
                      return (
                        <td key={seat.sheet_id ?? seat.display_name}>
                          {entry?.level_name ? `${entry.level_name}, ${points(entry.points ?? 0)} of ${points(criterion.max_points)}` : isIn(seat) ? "Not scored" : seatWord(seat)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  {seats.map((seat) => {
                    const total = isIn(seat) ? totalFor(section, seat) : null;
                    return <td key={seat.sheet_id ?? seat.display_name}>{total ? `${points(total.total_points)} of ${points(total.max_points)}` : seatWord(seat)}</td>;
                  })}
                </tr>
              </tfoot>
            </table>
          </div>
        </Disclosure>
      ))}
      {missing.length > 0 && (
        <p className="signal-field-hint">Not submitted: {missing.map((seat) => `${seat.display_name} (${seatWord(seat).toLowerCase()})`).join(", ")}.</p>
      )}
    </section>
  );
}

function SystemReading({ report }: { report: PanelistReportOut["report"] }) {
  return (
    <section className="signal-panelist-result__block" aria-labelledby="panelist-result-system">
      <h3 id="panelist-result-system">The system's reading, as a suggestion</h3>
      {report.status ? (
        <div className="signal-copy-flow">
          <ReadinessBand status={report.status} />
          {report.reason && <p>{report.reason}</p>}
        </div>
      ) : <p className="signal-field-hint">The system has no reading for this check.</p>}
      <p className="signal-field-hint">{report.system_reading_note ?? "This is the system's suggestion only. The panel's sheets and the chair's result decide."}</p>
    </section>
  );
}

/** Where the panel's findings stand, by check, before the chair records. */
function FindingsSummary({ flags }: { flags: readonly PanelistFlagOut[] }) {
  if (flags.length === 0) return null;
  const rows = new Map<string, { confirmed: number; dismissed: number; open: number }>();
  for (const flag of flags) {
    const row = rows.get(flag.check_kind) ?? { confirmed: 0, dismissed: 0, open: 0 };
    if (flag.finding_confirmed) row.confirmed += 1;
    else if (flag.overridden) row.dismissed += 1;
    else row.open += 1;
    rows.set(flag.check_kind, row);
  }
  const total = (key: "confirmed" | "dismissed" | "open") => [...rows.values()].reduce((sum, row) => sum + row[key], 0);
  return (
    <section className="signal-panelist-result__block" aria-labelledby="panelist-result-findings">
      <h3 id="panelist-result-findings">Findings</h3>
      <p className="signal-vis-chips">
        <StatusChip tone="info" icon="check-circle">{total("confirmed")} confirmed</StatusChip>
        <StatusChip tone="neutral" icon="minus">{total("dismissed")} dismissed</StatusChip>
        <StatusChip tone={total("open") > 0 ? "warning" : "success"} icon={total("open") > 0 ? "clock" : "check"}>{total("open")} open</StatusChip>
      </p>
      <ul className="signal-panelist-findings-summary">
        {[...rows.entries()].map(([kind, row]) => (
          <li key={kind}><strong>{CHECK_KIND_SHORT_LABEL[kind] ?? humanize(kind)}</strong>: {row.confirmed} confirmed, {row.dismissed} dismissed, {row.open} open</li>
        ))}
      </ul>
    </section>
  );
}

function MissingWarning({ comparison }: { comparison: PanelistChairComparisonOut }) {
  const missing = comparison.panelists.filter((seat) => seat.on_panel && !isIn(seat));
  if (missing.length === 0) return null;
  const names = missing.map((seat) => seat.display_name).join(", ");
  return (
    <Alert title={missing.length === 1 ? "1 sheet is not submitted" : `${missing.length} sheets are not submitted`} tone="warning">
      <p>Not submitted: {names}. You can still record the result. It will say which sheets were missing.</p>
    </Alert>
  );
}

const RecordedResult = forwardRef<HTMLElement, { record: PanelistResultRecord; onReopen: () => void; canReopen: boolean }>(function RecordedResult({ record, onReopen, canReopen }, ref) {
  const who = record.recorded_by_name
    ? `${record.recorded_by_name}${record.recorded_by_role === "instructor" ? " (instructor)" : record.recorded_by_role === "panel_chair" ? " (chair)" : ""}`
    : "the chair";
  return (
    <section ref={ref} tabIndex={-1} className="signal-panelist-result__block signal-panelist-result__recorded" aria-labelledby="panelist-result-recorded">
      <h3 id="panelist-result-recorded">Recorded result</h3>
      <StatusChip tone={DECISION_TONE[record.decision]}>{DECISION_LABEL[record.decision]}</StatusChip>
      <p>Recorded by {who}{record.recorded_at ? `, ${formatDateTime(record.recorded_at)}` : ""}.</p>
      {record.note && <blockquote className="signal-panelist-finding__excerpt">{record.note}</blockquote>}
      {record.missing_sheets && record.missing_sheets.length > 0 && (
        <Alert title="Recorded without every sheet" tone="warning">
          <p>These sheets were not submitted when the result was recorded: {record.missing_sheets.join(", ")}.</p>
        </Alert>
      )}
      {canReopen && <div><Button variant="secondary" onClick={onReopen}>Reopen the result</Button></div>}
    </section>
  );
});

function RecordDialog({ decision, busy, onConfirm, onClose }: {
  decision: Decision; busy: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog title="Record the result?" initialFocus="title" onClose={busy ? undefined : onClose}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Not yet</Button>
        <Button variant="primary" busy={busy} onClick={onConfirm}>Record {DECISION_LABEL[decision].toLowerCase()}</Button>
      </>}>
      <div className="signal-copy-flow">
        <p>This records the group's result as <strong>{DECISION_LABEL[decision]}</strong>. Score sheets and findings are frozen until you reopen it.</p>
      </div>
    </Dialog>
  );
}

function ReopenDialog({ checkRunId, revision, onClose }: { checkRunId: number; revision: number; onClose: () => void }) {
  const reopen = useReopenResult(checkRunId);
  const [reason, setReason] = useState("");
  const [attempted, setAttempted] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const invalid = attempted && reason.trim().length === 0;
  function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!reason.trim()) return;
    reopen.mutate({ reason: reason.trim(), expected_revision: revision }, { onSuccess: onClose });
  }
  return (
    <Dialog title="Reopen the result?" initialFocus="first-field" onClose={reopen.isPending ? undefined : onClose}
      actions={<>
        <Button variant="secondary" disabled={reopen.isPending} onClick={onClose}>Keep the result</Button>
        <Button type="submit" form={`${fieldId}-form`} variant="primary" busy={reopen.isPending}>Reopen the result</Button>
      </>}>
      <form id={`${fieldId}-form`} className="signal-copy-flow" onSubmit={submit}>
        <p>The recorded result stays in History. Score sheets and findings can change again until you record a result.</p>
        <label htmlFor={fieldId}>Reason (required)</label>
        <textarea id={fieldId} rows={4} maxLength={INSTRUCTOR_NOTE_MAX_LENGTH} value={reason} disabled={reopen.isPending}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
          onChange={(event) => { setReason(event.target.value); setAttempted(false); }} />
        {invalid && <p id={errorId} role="alert" className="signal-field-error">Give a reason before reopening.</p>}
        {reopen.isError && <Alert title="The result was not reopened" tone="warning" role="alert"><p>{writeRefusal(reopen.error)}</p></Alert>}
      </form>
    </Dialog>
  );
}

function DecisionForm({ enabled, revision, checkRunId, view, rules, whyId, onRecorded }: {
  enabled: boolean; revision: number | null; checkRunId: number; view?: PanelistReportOut["report"]; rules?: PanelistReportOut["decision_note_rules"]; whyId?: string; onRecorded?: () => void;
}) {
  const record = useRecordResult(checkRunId);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  // What is wrong with the note, said beside the note: ours before asking,
  // or the server's after it refused.
  const [noteError, setNoteError] = useState<string | null>(null);
  const legend = useId();
  const noteId = useId();
  const errorId = useId();
  const ready = enabled && decision !== null && revision !== null;
  const rule = decision !== null && view ? noteRule(decision, view, rules) : null;
  const needsReason = rule?.required ?? false;
  // The server states the shortest note; until it does, the shared setting stands in.
  const minLength = rules?.min_length ?? RESOLUTION_REASON_MIN_LENGTH;
  const tooShort = note.trim().length < minLength;

  function ask() {
    if (!ready) return;
    if (needsReason && tooShort) {
      setNoteError(`Explain why in at least ${minLength} characters. ${rule?.reason ?? ""}`.trim());
      document.getElementById(noteId)?.focus();
      return;
    }
    setNoteError(null);
    setConfirming(true);
  }

  function confirm() {
    if (decision === null || revision === null) return;
    record.mutate({ decision, note: note.trim() || null, expected_revision: revision }, {
      onSuccess: () => { setConfirming(false); onRecorded?.(); },
      onError: (error) => {
        // The reason belongs beside the note, where it can be fixed.
        setConfirming(false);
        setNoteError(writeRefusal(error));
        window.setTimeout(() => document.getElementById(noteId)?.focus(), 0);
      },
    });
  }

  return (
    <section className="signal-panelist-result__block" aria-labelledby="panelist-result-decision">
      <h3 id="panelist-result-decision">Record the result</h3>
      <fieldset className="signal-panelist-choices" disabled={!enabled} aria-describedby={enabled ? undefined : whyId}>
        <legend id={legend}>Result for this manuscript</legend>
        {DECISION_CHOICES.map((choice) => (
          <label key={choice.decision} className="signal-panelist-choice">
            <input type="radio" name="panelist-result" value={choice.decision} checked={decision === choice.decision}
              onChange={() => { setDecision(choice.decision); setNoteError(null); }} />
            <span className="signal-panelist-choice__title">{DECISION_LABEL[choice.decision]}</span>
            <span className="signal-panelist-choice__description">{choice.description}</span>
          </label>
        ))}
      </fieldset>
      <label htmlFor={noteId}>{decision === null ? "Note" : needsReason ? `Note (required, at least ${minLength} characters)` : "Note (optional for this result)"}</label>
      <textarea id={noteId} rows={3} maxLength={INSTRUCTOR_NOTE_MAX_LENGTH} value={note} disabled={!enabled}
        aria-required={needsReason || undefined} aria-invalid={noteError ? true : undefined} aria-describedby={noteError ? errorId : undefined}
        onChange={(event) => { setNote(event.target.value); setNoteError(null); }} />
      {noteError && <p id={errorId} role="alert" className="signal-field-error">{noteError}</p>}
      <p className="signal-field-hint">
        {decision === null
          ? `A note is required when the result differs from the system's reading or from where the panel's points stand against the pass mark. Choose a result to see whether it is required.`
          : needsReason ? (rule?.reason ?? "A note is required for this result.")
            : "The note is shown in the report. It is not required for this result."}
      </p>
      {enabled && revision === null && <p className="signal-field-hint">Reload the page before recording. The current assessment could not be read.</p>}
      <div><Button variant="primary" disabled={!ready} onClick={ask}>Record result</Button></div>
      {confirming && decision !== null && (
        <RecordDialog decision={decision} busy={record.isPending} onConfirm={confirm} onClose={() => setConfirming(false)} />
      )}
    </section>
  );
}

export function ResultTab({ checkRunId, sheet, report, onOpenSheet }: {
  checkRunId: number;
  sheet: PanelSheetOut;
  report: UseQueryResult<PanelistReportOut>;
  onOpenSheet: () => void;
}) {
  const submitted = sheet.status === "submitted";
  const recordedFlag = Boolean(report.data?.result_recorded ?? sheet.result_recorded);
  const comparison = useChairComparison(checkRunId, submitted || recordedFlag);
  const [reopening, setReopening] = useState(false);
  const whyId = useId();
  const recordedRef = useRef<HTMLElement>(null);
  const justRecorded = useRef(false);
  const recordedNow = Boolean(report.data?.result_recorded ?? sheet.result_recorded) || Boolean(report.data?.report.result);
  // After the chair records, the confirmation is what they should land on.
  useEffect(() => {
    if (recordedNow && justRecorded.current && recordedRef.current) {
      justRecorded.current = false;
      recordedRef.current.focus();
      recordedRef.current.scrollIntoView?.({ block: "start" });
    }
  }, [recordedNow, report.data]);

  if (!submitted && !recordedFlag) {
    return (
      <div className="signal-panelist-result">
        <Alert title="Your own score sheet comes first" tone="info">
          <p id={whyId}>{WHY_LOCKED}</p>
          <Button variant="secondary" onClick={onOpenSheet}>Go to your score sheet</Button>
        </Alert>
        <DecisionForm enabled={false} revision={null} checkRunId={checkRunId} whyId={whyId} />
      </div>
    );
  }
  if (report.isPending || comparison.isPending) return <Skeleton label="Loading the result" lines={5} />;
  if (report.isError || !report.data || comparison.isError || !comparison.data) {
    return (
      <Alert title="The result could not be loaded" tone="error" role="alert">
        <p>Nothing has been recorded or changed.</p>
        <Button variant="secondary" onClick={() => { void report.refetch(); void comparison.refetch(); }}>Try again</Button>
      </Alert>
    );
  }
  const view = report.data.report;
  const record = view.result ?? comparison.data.result ?? null;
  const revision = typeof view.assessment_revision === "number" ? view.assessment_revision : null;
  const recorded = recordedFlag || record !== null;
  return (
    <div className="signal-panelist-result">
      {record
        ? <RecordedResult ref={recordedRef} record={record} canReopen={revision !== null} onReopen={() => setReopening(true)} />
        : recorded && <Alert title="The result is recorded" tone="info"><p>The chair has recorded this group's result.</p></Alert>}
      <PanelPoints sections={view.rubric_sections} />
      <SheetsSideBySide comparison={comparison.data} />
      <SystemReading report={view} />
      <FindingsSummary flags={report.data.flags ?? []} />
      {!recorded && (
        <>
          <MissingWarning comparison={comparison.data} />
          <DecisionForm enabled revision={revision} checkRunId={checkRunId} view={view} rules={report.data.decision_note_rules} onRecorded={() => { justRecorded.current = true; }} />
        </>
      )}
      {reopening && revision !== null && <ReopenDialog checkRunId={checkRunId} revision={revision} onClose={() => setReopening(false)} />}
    </div>
  );
}
