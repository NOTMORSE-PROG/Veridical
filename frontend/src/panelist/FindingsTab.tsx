// Findings tab of the panelist desk (V-116). The panel works on a check's
// findings together: there is one state per finding, everyone on the panel
// and the instructor read the same thing, and each card says who last acted.
// Confirm, dismiss and add a note go through the panelist's own routes. Once
// the chair records the result the tab is read-only until it is reopened.
import { type FormEvent, useId, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { PanelistFlagOut, PanelistReportOut, PublicFindingDetailOut } from "../api/types";
import { useMe } from "../auth/useAuth";
import { CHECK_KIND_SHORT_LABEL, checkKindMeta, findingVerificationPrompt, humanize } from "../domain/checkKind";
import { instructorAnchor } from "../domain/sourceAnchor";
import { CitationComparison } from "../flags/CitationComparison";
import { formatDateTime } from "../domain/localDate";
import { problemLabel } from "../domain/problemLabel";
import { severityLabel } from "../domain/severity";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip, type StatusChipTone } from "../ui/StatusChip";
import { actionVerb, findingIsSettled, findingState, writeRefusal } from "./desk";
import { FrozenNotice } from "./FrozenNotice";
import { type FindingWrite, useFindingHistory, useFindingWrite } from "./useDesk";

type Compose = "confirm" | "dismiss" | "note" | "restore";

const SEVERITY_TONE: Record<PanelistFlagOut["severity"], StatusChipTone> = { high: "danger", med: "warning", low: "neutral" };

function kindWords(flag: PanelistFlagOut): string {
  if (flag.title?.trim()) return flag.title.trim();
  const problem = problemLabel(flag.problem_kind);
  return problem ?? CHECK_KIND_SHORT_LABEL[flag.check_kind] ?? humanize(flag.check_kind);
}

function History({ checkRunId, flagId }: { checkRunId: number; flagId: number }) {
  const [open, setOpen] = useState(false);
  const history = useFindingHistory(checkRunId, flagId, open);
  const regionId = useId();
  return (
    <div className="signal-panelist-finding__history">
      <button type="button" className="signal-link-button" aria-expanded={open} aria-controls={regionId} onClick={() => setOpen((value) => !value)}>
        {open ? "Hide history" : "Show history"}
        <span className="signal-visually-hidden"> of finding {flagId}</span>
      </button>
      <div id={regionId} hidden={!open}>
        {history.isPending && open && <Skeleton label="Loading the history" lines={2} />}
        {history.isError && <p role="alert" className="signal-field-error">The history could not be loaded.</p>}
        {history.data && (history.data.items.length === 0
          ? <p className="signal-field-hint">Nobody has acted on this finding yet.</p>
          : (
            <ol className="signal-panelist-finding__history-list">
              {history.data.items.map((item) => (
                <li key={`${item.action}-${item.at}`}>
                  <strong>{actionVerb(item.action)}</strong> by {item.actor_name}, {formatDateTime(item.at)}
                  {item.note && <span className="signal-panelist-finding__quote"> {item.note}</span>}
                </li>
              ))}
            </ol>
          ))}
      </div>
    </div>
  );
}

function Composer({ flag, mode, revision, checkRunId, onDone }: {
  flag: PanelistFlagOut;
  mode: Compose;
  revision: number | null;
  checkRunId: number;
  onDone: () => void;
}) {
  const write = useFindingWrite(checkRunId);
  const [text, setText] = useState("");
  const [attempted, setAttempted] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const required = mode !== "confirm";
  const copy = {
    confirm: { label: "Note (optional)", hint: "Agreeing needs no explanation. A note is shown to the whole panel.", submit: "Confirm finding", busy: "Confirming" },
    dismiss: { label: "Reason for dismissing (required)", hint: "Say why this is not a problem. The whole panel and the instructor read it.", submit: "Dismiss finding", busy: "Dismissing" },
    restore: { label: "Reason for restoring (required)", hint: "Say why this should be open again. The whole panel and the instructor read it.", submit: "Restore finding", busy: "Restoring" },
    note: { label: "Note (required)", hint: "A note is shown to the whole panel. It does not change the finding's state.", submit: "Save note", busy: "Saving note" },
  }[mode];
  const needsRevision = mode !== "note";
  const invalid = attempted && required && text.trim().length === 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    const words = text.trim();
    if (required && !words) return;
    let request: FindingWrite;
    if (mode === "note") request = { kind: "annotate", flagId: flag.id, annotation: words };
    else if (revision === null) return;
    else if (mode === "dismiss") request = { kind: "dismiss", flagId: flag.id, reason: words, revision };
    else if (mode === "restore") request = { kind: "restore", flagId: flag.id, reason: words, revision };
    else request = { kind: "confirm", flagId: flag.id, note: words || null, revision };
    write.mutate(request, { onSuccess: onDone });
  }

  const { data: me } = useMe();
  const changesState = mode !== "note";
  const earlier = changesState && flag.last_action && flag.last_action !== "annotated" && flag.last_actor_name
    && !(flag.last_actor_is_you ?? (flag.last_actor_role !== "instructor" && flag.last_actor_name === me?.display_name));
  return (
    <form className="signal-panelist-finding__form" onSubmit={submit} aria-label={`${copy.submit}, finding ${flag.id}`}>
      {earlier && (
        <Alert title="Someone on the panel has already acted on this" tone="info">
          <p>
            {flag.last_actor_name}{flag.last_actor_role === "instructor" ? " (instructor)" : ""} {actionVerb(flag.last_action!).toLowerCase()} this finding
            {flag.last_action_at ? ` on ${formatDateTime(flag.last_action_at)}` : ""}. What you do here replaces that for everyone on the panel and the instructor.
          </p>
        </Alert>
      )}
      <label htmlFor={fieldId}>{copy.label}</label>
      <textarea id={fieldId} rows={3} value={text} disabled={write.isPending} aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(event) => { setText(event.target.value); setAttempted(false); }} />
      <p className="signal-field-hint">{copy.hint}</p>
      {invalid && <p id={errorId} role="alert" className="signal-field-error">Write something before saving.</p>}
      {needsRevision && revision === null && <p className="signal-field-hint">Reload the findings before acting on one.</p>}
      {write.isError && <Alert title="Nothing was saved" tone="warning" role="alert"><p>{writeRefusal(write.error)}</p></Alert>}
      <div className="signal-control-cluster">
        <Button type="submit" variant="primary" busy={write.isPending} disabled={needsRevision && revision === null}>
          {write.isPending ? copy.busy : copy.submit}
        </Button>
        <Button type="button" variant="quiet" disabled={write.isPending} onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

/** What the instructor reads for the same finding: what the check found, the
 * numbers it compared, the quoted passage with where it is, and what to check. */
function Evidence({ flag, detail }: { flag: PanelistFlagOut; detail?: PublicFindingDetailOut }) {
  const pair = detail?.agreement_pair;
  const passage = detail?.passage_pair;
  const verdict = detail?.ai_verdict_summary ?? flag.problem_kind;
  const arithmetic: NonNullable<PanelistFlagOut["arithmetic"]> | null = flag.arithmetic ?? detail?.p_value_comparison ?? null;
  const quotes: { text: string; where: string | null; label: string | null }[] = pair
    ? [{ text: pair.intent_text, where: pair.intent_anchor, label: "Statement A" }, { text: pair.outcome_text, where: pair.outcome_anchor, label: "Statement B" }]
    : passage
      ? [{ text: passage.own_excerpt, where: flag.page_anchor, label: "In this manuscript" }, { text: passage.matched_excerpt, where: null, label: "Saved comparison excerpt" }]
      : flag.evidence_excerpt ? [{ text: flag.evidence_excerpt, where: flag.page_anchor, label: null }] : [];
  return (
    <div className="signal-panelist-finding__evidence">
      {detail?.ai_reasoning && (
        <section aria-label="What the check found">
          <h4>What the check found</h4>
          <p>{detail.ai_reasoning}</p>
        </section>
      )}
      {(arithmetic?.reported || arithmetic?.recalculated || arithmetic?.values?.length) ? (
        <dl className="signal-panelist-finding__numbers">
          {arithmetic.reported && <div><dt>Reported in manuscript</dt><dd>{arithmetic.reported}</dd></div>}
          {arithmetic.recalculated && <div><dt>Recalculated by the check</dt><dd>{arithmetic.recalculated}</dd></div>}
          {(arithmetic.values ?? []).map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}
        </dl>
      ) : null}
      {detail && (detail.citation_metadata_comparison || detail.citation_metadata_review_warning) && (
        <CitationComparison headingLevel={5} flag={{
          check_kind: flag.check_kind, ai_verdict_summary: detail.ai_verdict_summary,
          citation_metadata_comparison: detail.citation_metadata_comparison, citation_metadata_review_warning: detail.citation_metadata_review_warning,
        }} />
      )}
      {quotes.length > 0 && (
        <section aria-label="Quoted evidence">
          <h4>Quoted evidence</h4>
          {quotes.map((quote, index) => (
            <blockquote key={index} className="signal-panelist-finding__excerpt">
              {quote.label && <strong>{quote.label}: </strong>}{quote.text}
              {quote.where && <cite> {instructorAnchor(quote.where)}</cite>}
            </blockquote>
          ))}
        </section>
      )}
      <section aria-label="What to check">
        <h4>What to check</h4>
        <p>{flag.what_to_check ?? findingVerificationPrompt(flag.check_kind, verdict ?? null, Boolean(passage || pair), Boolean(detail?.citation_metadata_comparison))}</p>
      </section>
    </div>
  );
}

function FindingCard({ flag, detail, number, total, checkRunId, revision, frozen, onShow }: {
  flag: PanelistFlagOut;
  detail?: PublicFindingDetailOut;
  number: number;
  total: number;
  checkRunId: number;
  revision: number | null;
  frozen: boolean;
  onShow: (anchor: string) => void;
}) {
  const [compose, setCompose] = useState<Compose | null>(null);
  const state = findingState(flag);
  const settled = findingIsSettled(flag);
  const dismissed = Boolean(flag.overridden);
  const canConfirm = !frozen && !dismissed && !flag.finding_confirmed;
  const canDismiss = !frozen && !dismissed;
  const headingId = useId();
  return (
    <li className="signal-panelist-finding" data-settled={settled || undefined}>
      <article aria-labelledby={headingId}>
        <p className="signal-section-kicker">Finding {number} of {total} · {flag.check_family ?? checkKindMeta(flag.check_kind).eyebrow}</p>
        <header className="signal-panelist-finding__head">
          <h3 id={headingId}>{kindWords(flag)}</h3>
          <StatusChip tone={SEVERITY_TONE[flag.severity]} icon={flag.severity === "low" ? "neutral-circle" : "warning"}>{severityLabel(flag.severity)}</StatusChip>
          {flag.page_anchor && (
            <button type="button" className="signal-link-button" onClick={() => onShow(flag.page_anchor)}>
              Show in manuscript<span className="signal-visually-hidden"> ({flag.page_anchor}), finding {flag.id}</span>
            </button>
          )}
        </header>
        <Evidence flag={flag} detail={detail} />
        <div className="signal-panelist-finding__state">
          <StatusChip tone={state.tone} icon={state.icon}>{state.word}</StatusChip>
          {flag.last_action && flag.last_actor_name && flag.last_action_at && (
            <span className="signal-field-hint">
              {actionVerb(flag.last_action)} by {flag.last_actor_name}{flag.last_actor_role === "instructor" ? " (instructor)" : ""}, {formatDateTime(flag.last_action_at)}
            </span>
          )}
        </div>
        {flag.state_note && <p className="signal-panelist-finding__quote">{flag.state_note}</p>}
        {flag.annotation && (
          <p className="signal-panelist-finding__quote">
            <strong>Note{flag.annotation_by_name ? ` from ${flag.annotation_by_name}` : ""}:</strong> {flag.annotation}
          </p>
        )}
        {!frozen && (
          <div className="signal-control-cluster signal-panelist-finding__actions" role="group" aria-label={`Actions for finding ${flag.id}`}>
            {canConfirm && <Button variant="secondary" aria-pressed={compose === "confirm"} onClick={() => setCompose(compose === "confirm" ? null : "confirm")}>
              Confirm<span className="signal-visually-hidden"> as an issue, finding {flag.id}</span></Button>}
            {dismissed && <Button variant="secondary" aria-pressed={compose === "restore"} onClick={() => setCompose(compose === "restore" ? null : "restore")}>
              Restore<span className="signal-visually-hidden"> finding {flag.id}</span></Button>}
            {canDismiss && <Button variant="secondary" aria-pressed={compose === "dismiss"} onClick={() => setCompose(compose === "dismiss" ? null : "dismiss")}>
              Dismiss<span className="signal-visually-hidden"> finding {flag.id}</span></Button>}
            <Button variant="quiet" aria-pressed={compose === "note"} onClick={() => setCompose(compose === "note" ? null : "note")}>
              Add note<span className="signal-visually-hidden"> to finding {flag.id}</span></Button>
          </div>
        )}
        {compose && !frozen && <Composer flag={flag} mode={compose} revision={revision} checkRunId={checkRunId} onDone={() => setCompose(null)} />}
        <History checkRunId={checkRunId} flagId={flag.id} />
      </article>
    </li>
  );
}

export function FindingsTab({ checkRunId, report, frozen, onShow }: {
  checkRunId: number;
  report: UseQueryResult<PanelistReportOut>;
  frozen: boolean;
  onShow: (anchor: string) => void;
}) {
  if (report.isPending) return <Skeleton label="Loading the findings" lines={4} />;
  if (report.isError || !report.data) {
    return (
      <Alert title="The findings could not be loaded" tone="error" role="alert">
        <p>Your score sheet is not affected.</p>
        <Button variant="secondary" onClick={() => { void report.refetch(); }}>Try again</Button>
      </Alert>
    );
  }
  const flags = report.data.flags ?? [];
  const revision = typeof report.data.report.assessment_revision === "number" ? report.data.report.assessment_revision : null;
  if (flags.length === 0) {
    return <EmptyState title="No findings for this manuscript"><p>The integrity checks raised nothing to review.</p></EmptyState>;
  }
  // What still needs the panel comes first; the order within each part is the server's.
  const details = new Map((report.data.finding_details ?? []).map((detail) => [detail.id, detail]));
  // The number the instructor sees, when the server sends it; otherwise the server's order.
  const numbers = new Map(flags.map((flag, index) => [flag.id, flag.ordinal ?? index + 1]));
  const open = flags.filter((flag) => !findingIsSettled(flag));
  const settled = flags.filter(findingIsSettled);
  return (
    <div className="signal-panelist-findings">
      <p className="signal-vis-chips">
        <StatusChip tone={open.length > 0 ? "warning" : "success"} icon={open.length > 0 ? "clock" : "check-circle"}>
          {open.length} open
        </StatusChip>
        <StatusChip tone="neutral" icon="check">{settled.length} settled</StatusChip>
      </p>
      <p className="signal-field-hint">
        The panel works on these together. What one of you does here is what the others and the instructor see.
        A finding is a possible inconsistency to check, not a judgment about the students.
      </p>
      {frozen && <FrozenNotice record={report.data.report.result} />}
      <ul className="signal-panelist-finding-list" aria-label="Findings">
        {[...open, ...settled].map((flag) => (
          <FindingCard key={flag.id} flag={flag} detail={details.get(flag.id)} number={numbers.get(flag.id) ?? 0} total={flags.length} checkRunId={checkRunId} revision={revision} frozen={frozen} onShow={onShow} />
        ))}
      </ul>
    </div>
  );
}
