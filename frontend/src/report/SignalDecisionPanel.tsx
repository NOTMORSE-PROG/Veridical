import { useContext, useId, useRef, useState, type RefObject } from "react";
import type { Decision, ReportOut } from "../api/types";
import { INSTRUCTOR_NOTE_MAX_LENGTH, RESOLUTION_REASON_MIN_LENGTH } from "../config/ui";
import { automaticGradeLines, fillAutomaticConfirmation } from "../domain/automaticGrade";
import { DECISION_LABEL, DECISION_TONE } from "../domain/decisionTone";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { StatusChip } from "../ui/StatusChip";
import { ReadinessBand } from "../ui/ReadinessBand";
import { isAssessmentRevision } from "./assessmentRevision";
import { ReviewContext } from "./criterionReviewContext";
import { DecisionReadRecovery, type ReportReadRecovery } from "./ReportReadNotice";
import { resultDisplay } from "../domain/resultDisplay";
import { useDecisionReview } from "./useDecisionReview";
import { useDecideReport, useReopenReport } from "./useReport";
import { useExplicitActionFocus } from "../routing/useExplicitActionFocus";
import { RuleScopeSummary } from "./RuleScopeNotice";
import { unconfirmedAutomaticRuleRows } from "../domain/ruleScope";
import { WorkflowLink } from "../routing/WorkflowLink";
import { workspaceStepPath } from "./reviewStep";
import { formatDateTime } from "../domain/localDate";
import { Disclosure } from "../ui/Disclosure";
import { ReportIcon, type ReportIconName } from "./ReportVisuals";

const DECISION_COPY: Record<Decision, { title: string; confirm: string; phrase: string }> = {
  approved: { title: "Approve for defense?", confirm: "Approve for defense", phrase: "approved for defense" },
  returned: { title: "Return for revision?", confirm: "Return for revision", phrase: "returned for revision" },
  rejected: { title: "Reject this manuscript?", confirm: "Reject manuscript", phrase: "rejected" },
};
const STATUSES_REQUIRING_REASON: Record<Decision, ReadonlySet<ReportOut["status"]>> = {
  approved: new Set(["not_ready", "conditionally_ready", "needs_review"]),
  rejected: new Set(["ready", "needs_review"]), returned: new Set(),
};

function CurrentAssessmentReview({ review, busy, onRebind }: { review: ReturnType<typeof useDecisionReview>; busy: boolean; onRebind: (trigger: HTMLElement) => void }) {
  if (review.canSubmit) return null;
  return <div className="signal-copy-flow">
    <p>The assessment changed or needs a current read. Your reason is kept. Review its current record before confirming.</p>
    <Button variant="secondary" disabled={busy || review.reading} busy={review.reading} onClick={() => { void review.reviewCurrent(); }}>Review current assessment</Button>
    {review.error && <p role="alert">{review.error}</p>}
    {review.reviewed && <div className="signal-copy-flow"><h3>Current assessment</h3>
      <ReadinessBand status={review.reviewed.status} />
      <RuleScopeSummary rows={review.reviewed.results} checkRunId={review.reviewed.check_run_id} linkToRecords={false} />
      <p>{review.reviewed.pending_review_count} {review.reviewed.pending_review_count === 1 ? "criterion remains" : "criteria remain"} unresolved. Instructor decision: {review.reviewed.decision ? DECISION_LABEL[review.reviewed.decision] : "Not recorded"}.</p>
      <ul>{review.reviewed.results.map(row => <li key={row.criterion_id}>{row.text}: {resultDisplay(row).label}</li>)}</ul>
      {review.canRebind && <Button variant="secondary" disabled={busy} onClick={event => onRebind(event.currentTarget)}>Use my reason with this current assessment</Button>}
    </div>}
  </div>;
}

type DialogOutcome = (report: ReportOut) => void;
function DecisionDialog({ decision, report, manuscriptLabel, onClose, onSaved, fallbackFocusRef, readFailed, retrying, onRetry }: ReportReadRecovery & {
  decision: Decision; report: ReportOut; manuscriptLabel: string; onClose: () => void;
  onSaved: DialogOutcome; fallbackFocusRef: RefObject<HTMLHeadingElement | null>;
}) {
  const [note, setNote] = useState("");
  const [attempted, setAttempted] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const followAction = useExplicitActionFocus(() => reasonRef.current);
  const errorId = useId();
  const decide = useDecideReport(report.check_run_id);
  const review = useDecisionReview(report, decision, readFailed);
  const drafts = useContext(ReviewContext);
  const copy = DECISION_COPY[decision];
  const pendingReturn = decision === "returned" && report.pending_review_count > 0;
  // Automatic grades left unchanged count as the instructor's agreement.
  const automaticGrades = report.results.filter(row => !row.resolution && automaticGradeLines(row).length > 0).length;
  const reasonRequired = pendingReturn || STATUSES_REQUIRING_REASON[decision].has(report.status);
  const invalid = attempted && reasonRequired && note.trim().length < RESOLUTION_REASON_MIN_LENGTH;
  function submit() {
    if (!review.isCurrent() || !review.canSubmit || !isAssessmentRevision(review.expectedRevision)) return;
    setAttempted(true);
    if (reasonRequired && note.trim().length < RESOLUTION_REASON_MIN_LENGTH) { reasonRef.current?.focus(); return; }
    decide.mutate({ decision, note: note.trim() || null, expected_revision: review.expectedRevision }, {
      onSuccess: saved => { if (review.isCurrent()) { onSaved(saved); onClose(); } }, onError: review.freeze,
    });
  }
  return <Dialog title={copy.title} initialFocus="title" onClose={decide.isPending ? undefined : onClose} fallbackFocusRef={fallbackFocusRef}
    actions={<><Button variant="secondary" disabled={decide.isPending} onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={!review.canSubmit} busy={decide.isPending} onClick={submit}>{decide.isPending && decision === "returned" ? "Recording return" : copy.confirm}</Button></>}>
    <div className="signal-decision-dialog" aria-busy={decide.isPending}>
      <div className="signal-decision-dialog__band"><span>{readFailed ? "Last loaded readiness band" : unconfirmedAutomaticRuleRows(report.results).length ? "Saved readiness band" : "VERIDICAL readiness band"}</span><ReadinessBand status={report.status} /></div>
      <RuleScopeSummary rows={report.results} checkRunId={report.check_run_id} linkToRecords={false} />
      {readFailed && <DecisionReadRecovery retrying={retrying} onRetry={onRetry} />}
      <CurrentAssessmentReview review={review} busy={decide.isPending} onRebind={trigger => followAction(trigger, review.rebind)} />
      <p>This records {manuscriptLabel} as {copy.phrase}{pendingReturn ? ` with ${report.pending_review_count} unresolved ${report.pending_review_count === 1 ? "criterion" : "criteria"}. Returning does not grade or exclude ${report.pending_review_count === 1 ? "it" : "them"}.` : "."} The report becomes read-only until you reopen it with a reason.</p>
      {automaticGrades > 0 && <p>{fillAutomaticConfirmation(automaticGrades)}</p>}
      {drafts && (drafts.drafts.size > 0 || drafts.revisions.hasDrafts) && <p>Your entered criterion drafts are kept and locked. After reopening, review each current criterion before using its draft.</p>}
      {drafts?.revisions.hasUnknownAttempt && <p>An earlier revision save could not be confirmed. This decision uses the current judgments shown and does not cancel that request.</p>}
      <label><span>{pendingReturn ? "Reason for return (required)" : reasonRequired ? "Reason (required)" : "Note (optional)"}</span>
        <textarea ref={reasonRef} rows={4} maxLength={INSTRUCTOR_NOTE_MAX_LENGTH} disabled={decide.isPending} value={note}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : "signal-decision-note-hint"}
          onChange={event => { setNote(event.target.value); setAttempted(false); }} /></label>
      <p id="signal-decision-note-hint" className="signal-field-hint">{pendingReturn ? "Explain what needs revision and which judgments remain incomplete. " : reasonRequired ? "This choice differs from VERIDICAL's readiness band, so explain your judgment. " : ""}Recorded in History and shown in the report, PDF and active share link.</p>
      <p className="signal-field-hint">{note.length} of {INSTRUCTOR_NOTE_MAX_LENGTH} characters</p>
      {invalid && <p id={errorId} role="alert" className="signal-field-error">{note.trim() ? `Enter at least ${RESOLUTION_REASON_MIN_LENGTH} characters and explain your judgment.` : pendingReturn ? "Enter a reason for returning the manuscript with unresolved criteria." : "Enter a reason before confirming."}</p>}
      {decide.isError && <Alert title="Saving could not be confirmed" tone="error" role="alert">Your entered reason is kept. Review the current assessment before trying again.</Alert>}
    </div>
  </Dialog>;
}

function ReopenDialog({ report, onClose, onSaved, fallbackFocusRef, readFailed, retrying, onRetry }: ReportReadRecovery & {
  report: ReportOut; onClose: () => void; onSaved: DialogOutcome; fallbackFocusRef: RefObject<HTMLHeadingElement | null>;
}) {
  const [reason, setReason] = useState("");
  const [attempted, setAttempted] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const reopen = useReopenReport(report.check_run_id);
  const followAction = useExplicitActionFocus(() => reasonRef.current);
  const review = useDecisionReview(report, "reopen", readFailed);
  const invalid = attempted && reason.trim().length < RESOLUTION_REASON_MIN_LENGTH;
  function submit() {
    if (!review.isCurrent() || !review.canSubmit || !isAssessmentRevision(review.expectedRevision)) return;
    setAttempted(true);
    if (reason.trim().length < RESOLUTION_REASON_MIN_LENGTH) { reasonRef.current?.focus(); return; }
    reopen.mutate({ reason: reason.trim(), expected_revision: review.expectedRevision }, {
      onSuccess: saved => { if (review.isCurrent()) { onSaved(saved); onClose(); } }, onError: review.freeze,
    });
  }
  return <Dialog title="Reopen this decision?" initialFocus="title" onClose={reopen.isPending ? undefined : onClose} fallbackFocusRef={fallbackFocusRef}
    actions={<><Button variant="secondary" disabled={reopen.isPending} onClick={onClose}>Keep decision</Button>
      <Button variant="primary" disabled={!review.canSubmit} busy={reopen.isPending} onClick={submit}>Reopen decision</Button></>}>
    <div className="signal-decision-dialog">
      <RuleScopeSummary rows={report.results} checkRunId={report.check_run_id} linkToRecords={false} />
      {readFailed && <DecisionReadRecovery retrying={retrying} onRetry={onRetry} />}
      <CurrentAssessmentReview review={review} busy={reopen.isPending} onRebind={trigger => followAction(trigger, review.rebind)} />
      <p>The current decision stays in History. Reopening permits further instructor review. It does not confirm or save earlier unsaved drafts; review each current criterion before using its draft.</p>
      <label><span>Reason (required)</span><textarea ref={reasonRef} rows={4} maxLength={INSTRUCTOR_NOTE_MAX_LENGTH} disabled={reopen.isPending} value={reason}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
        onChange={event => { setReason(event.target.value); setAttempted(false); }} /></label>
      {invalid && <p id={errorId} role="alert" className="signal-field-error">{reason.trim() ? `Enter at least ${RESOLUTION_REASON_MIN_LENGTH} characters.` : "Enter a reason before reopening."}</p>}
      {reopen.isError && <Alert title="Saving could not be confirmed" tone="error" role="alert">Your entered reason is kept. Review the current assessment before trying again.</Alert>}
    </div>
  </Dialog>;
}

// The three decisions are drawn with equal weight, in the same quiet style,
// so the screen never nudges the instructor toward one of them.
const DECISION_CHOICES: readonly { decision: Decision; title: string; description: string; needsEveryJudgment: boolean; icon: ReportIconName }[] = [
  { decision: "approved", title: "Approve for defense", description: "The group may proceed to defense.", needsEveryJudgment: true, icon: "approve" },
  { decision: "returned", title: "Return for revision", description: "The group revises and you check again.", needsEveryJudgment: false, icon: "return" },
  { decision: "rejected", title: "Reject", description: "The manuscript does not proceed.", needsEveryJudgment: true, icon: "reject" },
];

function ChoiceButton({ title, description, icon, disabled, onClick }: { title: string; description: string; icon: ReportIconName; disabled: boolean; onClick: () => void }) {
  const titleId = useId();
  const descriptionId = useId();
  // The title alone names the button; the second line describes it.
  // The icon is the same ink for all three: it says which choice this is, not which is better.
  return <button type="button" className="signal-choice-button" aria-labelledby={titleId} aria-describedby={descriptionId} disabled={disabled} onClick={onClick}>
    <span className="signal-choice-button__icon"><ReportIcon name={icon} size={24} /></span>
    <span id={titleId} className="signal-choice-button__title">{title}</span>
    <span id={descriptionId} className="signal-choice-button__description">{description}</span>
  </button>;
}

/**
 * Screen 4w, Decision tab: where the instructor records, or reopens, the
 * decision. `onReviewCriteria` opens the Criteria tab in place; a host
 * without one gets a link to the review workspace.
 */
export function SignalDecisionPanel({ report, manuscriptLabel, readFailed, retrying, onRetry, onReviewCriteria }: ReportReadRecovery & { report: ReportOut; manuscriptLabel: string; onReviewCriteria?: () => void }) {
  const [openDecision, setOpenDecision] = useState<Decision>();
  const [reopen, setReopen] = useState(false);
  const [receipt, setReceipt] = useState<ReportOut>();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pending = report.pending_review_count > 0;
  const unavailable = readFailed || !isAssessmentRevision(report.assessment_revision);
  const pendingReason = `${report.pending_review_count} ${report.pending_review_count === 1 ? "criterion still needs" : "criteria still need"} your judgment.`;
  function saved(current: ReportOut) { setReceipt(current); }
  return <Panel id="final-decision" title="Your decision" headingId="decision-heading" headingRef={headingRef} headingFocusable flow="copy" className="signal-decision-gate"
    count={report.decision ? <StatusChip tone={DECISION_TONE[report.decision]}>{DECISION_LABEL[report.decision]}</StatusChip> : undefined}>
    <p>VERIDICAL does not approve or block a defense. You record the decision.</p>
    {receipt && <p role="status" className="signal-decision-gate__receipt">{receipt.decision === "returned" ? `Return for revision recorded. ${receipt.pending_review_count} criteria remain unresolved.` : receipt.decision === null ? "Decision reopened. Earlier drafts still need current review before confirmation." : `${DECISION_LABEL[receipt.decision]} recorded.`}</p>}
    {readFailed && <DecisionReadRecovery retrying={retrying} onRetry={onRetry} />}
    <RuleScopeSummary rows={report.results} checkRunId={report.check_run_id} />
    {!report.rubric_is_current && <Alert title="A newer rubric version is active" tone="warning">This report remains pinned to the rubric used when the check ran. Start a new check if the newer version should govern your decision.</Alert>}
    {report.decision ? <div className="signal-decision-record">
      <p>Recorded by you{report.decided_at ? ` on ${formatDateTime(report.decided_at)}` : ""}. This is the instructor's decision, not an automated approval or block.</p>
      {report.decision === "returned" && pending && <p>{report.pending_review_count} criteria remain unresolved. Their original outcomes and assessment limits are preserved. Reopen this decision before making further judgments.</p>}
      {report.decision_note && <blockquote><strong>Decision note</strong><span>{report.decision_note}</span></blockquote>}
      <div className="signal-control-cluster">
        <ActionLink to={`/report/${report.check_run_id}`} variant="primary">Open report</ActionLink>
        <Button variant="secondary" disabled={unavailable} onClick={() => setReopen(true)}>Reopen this decision</Button>
      </div>
    </div> : <div className="signal-decision-choice">
      <div className="signal-decision-choice__actions">
        {DECISION_CHOICES.map((choice) => <ChoiceButton key={choice.decision} title={choice.title} description={choice.description} icon={choice.icon}
          disabled={unavailable || (pending && choice.needsEveryJudgment)} onClick={() => setOpenDecision(choice.decision)} />)}
      </div>
      {/* A disabled choice always has its reason printed beside it. */}
      {pending && <p className="signal-decision-choice__reason">
        <strong>{pendingReason}</strong> Approve and Reject wait for them. {onReviewCriteria
          ? <Button variant="quiet" onClick={onReviewCriteria}>Open Criteria</Button>
          : <WorkflowLink className="signal-link-button" to={workspaceStepPath(report.check_run_id, "criteria")}>Open Criteria</WorkflowLink>}
      </p>}
      {pending && <Disclosure summary="Returning with criteria still open">
        <p>You can return this manuscript for revision with a reason; returning does not grade or exclude these criteria.</p>
      </Disclosure>}
    </div>}
    {openDecision && <DecisionDialog key={`${report.check_run_id}:${openDecision}`} decision={openDecision} report={report} manuscriptLabel={manuscriptLabel} readFailed={readFailed} retrying={retrying} onRetry={onRetry} onClose={() => setOpenDecision(undefined)} onSaved={saved} fallbackFocusRef={headingRef} />}
    {reopen && <ReopenDialog key={`${report.check_run_id}:reopen`} report={report} readFailed={readFailed} retrying={retrying} onRetry={onRetry} onClose={() => setReopen(false)} onSaved={saved} fallbackFocusRef={headingRef} />}
  </Panel>;
}

/**
 * Screen 4h: the report is the read-only record. It shows the decision that
 * was recorded and links to the review workspace, the one place a decision
 * is recorded or reopened.
 */
export function DecisionRecord({ report }: { report: ReportOut }) {
  const reviewPath = workspaceStepPath(report.check_run_id, "decision");
  return <Panel id="final-decision" title="Decision" headingId="decision-heading" headingFocusable flow="copy" className="signal-decision-gate"
    count={report.decision ? <StatusChip tone={DECISION_TONE[report.decision]}>{DECISION_LABEL[report.decision]}</StatusChip> : undefined}>
    {report.decision ? <div className="signal-decision-record">
      <p>Recorded by you{report.decided_at ? ` on ${formatDateTime(report.decided_at)}` : ""}. This is the instructor's decision, not an automated approval or block.</p>
      {report.decision === "returned" && report.pending_review_count > 0 && <p>{report.pending_review_count} criteria remain unresolved. Their original outcomes and assessment limits are preserved.</p>}
      {report.decision_note && <blockquote><strong>Decision note</strong><span>{report.decision_note}</span></blockquote>}
      <p className="signal-field-hint">To reopen this decision, open the review and go to its Decision tab.</p>
    </div> : <>
      <p><StatusChip icon="clock">No decision recorded yet</StatusChip></p>
      <p>VERIDICAL does not approve or block a defense; you record the decision in the review.</p>
      <ActionLink to={reviewPath} variant="secondary">Record decision in review</ActionLink>
    </>}
  </Panel>;
}
