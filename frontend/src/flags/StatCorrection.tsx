// Screen 4w, finding detail (and /flags/:flagId): "Check the values" on a
// statistics finding. The instructor enters a number as the manuscript
// prints it; the same arithmetic runs again on the server. Nothing is
// overwritten: the original reading stays beside every correction.
import { type FormEvent, useId, useState } from "react";
import { ApiError } from "../api/client";
import type { CorrectStatValuesOut, FlagOut, StatRecheckOut, StatValuesOut } from "../api/types";
import { formatDateTime } from "../domain/localDate";
import { problemLabel } from "../domain/problemLabel";
import { humanize } from "../domain/checkKind";
import { useReport } from "../report/useReport";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { StatusChip } from "../ui/StatusChip";
import {
  RECHECK_OUTCOME,
  STAT_CORRECTION_COPY as COPY,
  correctedValues,
  displayValue,
  fieldError,
  findingStateAfter,
  initialDrafts,
  originalValues,
  rowKeyFor,
  sameValues,
  statRows,
  valuesInForce,
} from "./statCorrectionRules";
import { useCorrectStatValues, useFlag } from "./useFlag";

function kindLabel(kind: string | null): string | null {
  if (!kind) return null;
  return problemLabel(kind) ?? humanize(kind);
}

function valueList(stat: StatValuesOut, values: Readonly<Record<string, number>>): string {
  return statRows(stat.fields).map((row) => `${row.field.label} ${displayValue(row, values)}`).join(", ");
}

function RecheckOutcome({ result }: { result: StatRecheckOut }) {
  const outcome = RECHECK_OUTCOME[result.state];
  return (
    <div className="signal-stat-correction__outcome">
      <StatusChip tone={outcome.tone} icon={outcome.icon}>{outcome.chip}</StatusChip>
      <p>{outcome.sentence}</p>
    </div>
  );
}

/** Original, corrected and the rechecked outcome, side by side. */
function RecheckResult({ stat, sent, out, confirmed }: {
  stat: StatValuesOut;
  sent: Record<string, number>;
  out: CorrectStatValuesOut;
  confirmed: boolean;
}) {
  const correction = out.stat_values?.latest_correction;
  const result = correction?.result;
  const corrected = correction?.values ?? sent;
  const original = originalValues(stat);
  if (!result) return null;
  return (
    <Panel variant="inset" title={COPY.result} headingLevel={3} className="signal-stat-correction__result">
      <div aria-live="polite" className="signal-stat-correction__result-body">
        <dl className="signal-stat-correction__compare">
          <div>
            <dt>{COPY.read}</dt>
            <dd>{valueList(stat, original)}</dd>
          </div>
          <div>
            <dt>{COPY.yours}</dt>
            <dd>{valueList(stat, corrected)}</dd>
          </div>
          <div>
            <dt>{COPY.resultColumn}</dt>
            <dd><RecheckOutcome result={result} /></dd>
          </div>
        </dl>
        {result.summary && <p className="signal-stat-correction__summary">{result.summary}</p>}
        {result.severity_note && <Alert title="Severity is not recalculated" tone="info"><p>{result.severity_note}</p></Alert>}
        <p className="signal-stat-correction__state" role="status">{findingStateAfter(result, confirmed)}</p>
      </div>
    </Panel>
  );
}

function CorrectionForm({ flag, stat, expectedRevision, onClose }: {
  flag: FlagOut;
  stat: StatValuesOut;
  expectedRevision: number;
  onClose: () => void;
}) {
  const formId = useId();
  const reasonId = useId();
  const rows = statRows(stat.fields);
  const correct = useCorrectStatValues(flag.id);
  const flagQuery = useFlag(flag.id);
  const reportQuery = useReport(flag.check_run_id);
  const [drafts, setDrafts] = useState<Record<string, string>>(() => initialDrafts(stat));
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [result, setResult] = useState<{ sent: Record<string, number>; out: CorrectStatValuesOut }>();
  const [problem, setProblem] = useState<"conflict" | "unavailable" | "failed">();
  const [problemMessage, setProblemMessage] = useState<string>();
  const [reloading, setReloading] = useState(false);

  const original = originalValues(stat);
  const hasPrefill = Object.values(initialDrafts(stat)).some((text) => text !== "");
  const localErrors = Object.fromEntries(rows.map((row) => [row.field.key, fieldError(row, drafts[row.field.key] ?? "")]));
  const invalid = Object.values(localErrors).some((message) => message !== null);
  const values = invalid ? null : correctedValues(stat, drafts);
  const unchanged = values !== null && sameValues(values, valuesInForce(stat));
  const busy = correct.isPending;

  function edit(key: string, text: string) {
    setDrafts((current) => ({ ...current, [key]: text }));
    setServerErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    setFormError(undefined);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(Object.fromEntries(rows.map((row) => [row.field.key, true])));
    if (invalid || values === null || unchanged || busy) return;
    setProblem(undefined);
    setFormError(undefined);
    setServerErrors({});
    const sent = values;
    correct.mutate(
      { expected_revision: expectedRevision, values: sent, note: note.trim() || null },
      {
        onSuccess: (out) => setResult({ sent, out }),
        onError: (error) => {
          if (error instanceof ApiError && error.status === 422) {
            const fields = Array.isArray(error.details.fields) ? error.details.fields as { field?: unknown; message?: unknown }[] : [];
            const byRow: Record<string, string> = {};
            let general: string | undefined;
            for (const item of fields) {
              if (typeof item.field !== "string" || typeof item.message !== "string") continue;
              const key = rowKeyFor(item.field);
              if (rows.some((row) => row.field.key === key)) byRow[key] ??= item.message;
              else general ??= item.message;
            }
            // A request-shape refusal names its field as "values.<key>".
            for (const [path, message] of error.fieldMessages) {
              const key = rowKeyFor(path.replace(/^values\./, ""));
              if (rows.some((row) => row.field.key === key)) byRow[key] ??= message;
              else general ??= message;
            }
            setServerErrors(byRow);
            setFormError(general ?? (Object.keys(byRow).length === 0 ? error.message : undefined));
            return;
          }
          if (error instanceof ApiError && error.status === 409) {
            setProblem(error.code === "stat_correction_unavailable" ? "unavailable" : "conflict");
            setProblemMessage(error.message);
            return;
          }
          setProblem("failed");
        },
      },
    );
  }

  async function reload() {
    setReloading(true);
    try {
      await Promise.all([flagQuery.refetch(), reportQuery.refetch()]);
      setProblem(undefined);
    } finally {
      setReloading(false);
    }
  }

  const disabledReason = !invalid && unchanged ? COPY.needOne : undefined;
  return (
    <Dialog
      title={COPY.section}
      size="lg"
      onClose={busy ? undefined : onClose}
      initialFocus="first-field"
      footerNote={disabledReason ? <span id={reasonId}>{disabledReason}</span> : undefined}
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={busy}>{COPY.close}</Button>
        <Button
          variant="quiet"
          disabled={busy}
          onClick={() => {
            setDrafts(Object.fromEntries(rows.map((row) => [row.field.key, ""])));
            setServerErrors({});
            setFormError(undefined);
            setTouched({});
          }}
        >
          {COPY.reset}
        </Button>
        <Button
          type="submit"
          form={formId}
          variant="primary"
          busy={busy}
          disabled={unchanged}
          aria-describedby={disabledReason ? reasonId : undefined}
        >
          {COPY.recheck}
        </Button>
      </>}
    >
      <form id={formId} className="signal-stat-correction__form signal-group-flow" onSubmit={submit} noValidate>
        <p>{COPY.intro}</p>
        {kindLabel(stat.kind) && <p className="signal-field-hint">Finding: {kindLabel(stat.kind)}</p>}
        <p className="signal-field-hint">{hasPrefill ? `${COPY.prefilled} ${COPY.emptyMeansKeep}` : COPY.emptyMeansKeep}</p>
        <table className="signal-stat-correction__table">
          <caption className="signal-visually-hidden">{COPY.section}</caption>
          <thead>
            <tr>
              <th scope="col">{COPY.value}</th>
              <th scope="col">{COPY.read}</th>
              <th scope="col">{COPY.yours}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const key = row.field.key;
              const inputId = `${formId}-${key}`;
              const message = serverErrors[key] ?? (touched[key] || (drafts[key] ?? "") !== "" ? localErrors[key] : null);
              const bounds = row.field.exclusive_minimum
                ? `Above ${row.field.minimum}, up to ${row.field.maximum}`
                : `From ${row.field.minimum} to ${row.field.maximum}`;
              return (
                <tr key={key}>
                  <th scope="row">
                    <label htmlFor={inputId}>{row.field.label}</label>
                  </th>
                  <td className="signal-stat-correction__read">{displayValue(row, original)}</td>
                  <td>
                    <input
                      id={inputId}
                      className="signal-input signal-stat-correction__input"
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      aria-label={`Correction for ${row.field.label}`}
                      aria-invalid={message ? true : undefined}
                      aria-describedby={`${inputId}-bounds${message ? ` ${inputId}-error` : ""}`}
                      value={drafts[key] ?? ""}
                      disabled={busy}
                      onChange={(event) => edit(key, event.target.value)}
                      onBlur={() => setTouched((current) => ({ ...current, [key]: true }))}
                    />
                    <span id={`${inputId}-bounds`} className="signal-field-hint signal-stat-correction__bounds">{bounds}</span>
                    {message && <span id={`${inputId}-error`} role="alert" className="signal-field-error signal-stat-correction__error">{message}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="signal-field">
          <label htmlFor={`${formId}-note`}>{COPY.note}</label>
          <textarea
            id={`${formId}-note`}
            className="signal-input"
            rows={2}
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {formError && <p role="alert" className="signal-field-error">{formError}</p>}
        {problem === "conflict" && (
          <Alert title={COPY.conflictTitle} tone="warning" role="alert">
            {problemMessage && <p>{problemMessage}</p>}
            <p>{COPY.conflictBody}</p>
            <Button type="button" variant="secondary" busy={reloading} onClick={() => void reload()}>{COPY.reload}</Button>
          </Alert>
        )}
        {problem === "unavailable" && (
          <Alert title={COPY.unavailableTitle} tone="warning" role="alert">
            {problemMessage && <p>{problemMessage}</p>}
          </Alert>
        )}
        {problem === "failed" && (
          <Alert title={COPY.failed} tone="error" role="alert">
            <Button type="submit" variant="secondary">{COPY.tryAgain}</Button>
          </Alert>
        )}
      </form>
      {result && <RecheckResult stat={stat} sent={result.sent} out={result.out} confirmed={flag.finding_confirmed === true} />}
    </Dialog>
  );
}

/**
 * The section on a statistics finding. Rendered only when the finding's
 * checked values can be corrected; every other finding shows nothing.
 */
export function StatCorrectionSection({ flag }: { flag: FlagOut }) {
  const stat = flag.stat_values;
  const report = useReport(flag.check_run_id);
  const [open, setOpen] = useState(false);
  const headingId = useId();
  if (!stat) return null;
  const latest = stat.latest_correction;
  const revision = report.data?.assessment_revision;
  const decided = report.data ? report.data.decision !== null : false;
  const ready = report.isSuccess && typeof revision === "number";

  return (
    <section className="signal-document-detail-section signal-stat-correction" aria-labelledby={headingId}>
      <h3 id={headingId}>{COPY.section}</h3>
      <p>{COPY.intro}</p>
      {latest && (
        <div className="signal-stat-correction__latest">
          <p className="signal-text-strong">
            {COPY.latest}, {formatDateTime(latest.created_at)}
            {stat.correction_count > 1 ? ` (${stat.correction_count} corrections so far)` : ""}
          </p>
          <RecheckOutcome result={latest.result} />
          <dl className="signal-stat-correction__compare">
            <div><dt>{COPY.read}</dt><dd>{valueList(stat, originalValues(stat))}</dd></div>
            <div><dt>{COPY.yours}</dt><dd>{valueList(stat, valuesInForce(stat))}</dd></div>
          </dl>
          {latest.result.severity_note && <p className="signal-field-hint">{latest.result.severity_note}</p>}
          {latest.note && <p className="signal-field-hint">Note: {latest.note}</p>}
        </div>
      )}
      {decided ? (
        <p className="signal-field-hint">{COPY.decided}</p>
      ) : ready ? (
        <div><Button variant="secondary" onClick={() => setOpen(true)}>{COPY.open}</Button></div>
      ) : report.isError ? (
        <Alert title="The current assessment could not be loaded" tone="error">
          <p>Values cannot be corrected until it loads.</p>
          <Button variant="secondary" onClick={() => void report.refetch()}>{COPY.tryAgain}</Button>
        </Alert>
      ) : (
        <p className="signal-field-hint" role="status">{COPY.waitingReport}</p>
      )}
      {open && ready && (
        <CorrectionForm
          key={flag.id}
          flag={flag}
          stat={stat}
          expectedRevision={revision}
          onClose={() => setOpen(false)}
        />
      )}
    </section>
  );
}
