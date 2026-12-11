// Score sheet (/my-sheets/:checkRunId, V-109, spec 4.14; backend V-103).
// The panelist's workbench: the manuscript on one side with their own
// comments, the sheet on the other. Every row is confirmed by the panelist:
// keeping a suggestion, changing it with a reason, scoring a presentation
// row, or one explicit "accept all" for the pre-filled paper rows. Nothing
// is submitted for them, and what the instructor recorded stays hidden
// until they submit.
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { ApiError } from "../api/client";
import type { FlagSummaryOut, PanelSheetOut, SheetEntryOut } from "../api/types";
import { ManuscriptSourcePane } from "../document/ManuscriptSourcePane";
import { useReviewWorkspaceCapacity } from "../document/useReviewWorkspaceCapacity";
import { formatDateTime } from "../domain/localDate";
import { anchorLocationKey } from "../domain/sourceAnchor";
import { useMe } from "../auth/useAuth";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Disclosure } from "../ui/Disclosure";
import { PageHeader } from "../ui/PageHeader";
import { IconChip, PassMarkTrack, SetupIcon, SplitBar } from "../ui/SetupVisuals";
import { PASS_POSITION_LOOK, passPosition, ratingOutOf100, sheetProgressParts } from "./panelVisuals";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/StatusChip";
import { FindingsTab } from "../panelist/FindingsTab";
import { FrozenNotice } from "../panelist/FrozenNotice";
import { ResultTab } from "../panelist/ResultTab";
import { RESULT_RECORDED_CODE, isSystemSuggestion, PASS_STATE_LOOK } from "../panelist/desk";
import { Tabs } from "../ui/Tabs";
import { tabPanelProps } from "../ui/tabIds";
import { CommentsRail } from "./comments/CommentsRail";
import { useCommentWorkspace } from "./comments/useCommentWorkspace";
import { passMarkInPoints } from "../panelist/desk";
import { points } from "./panelWords";
import { SheetRow } from "./SheetRow";
import { SignalIcon } from "../ui/icons";
import {
  type BlockingReason, blockingReasons, confirmedPoints, hasDecidedSuggestion, type PendingChange, progressSentence, sheetProgress, submitSummary, submitSummaryLines, unsureLeftOut,
} from "./sheetLogic";
import {
  useAcceptAllSuggestions, usePanelistParagraphs, usePanelistReport, usePanelistViewer, useScoreSheet, useSetSheetEntry, useSubmitSheet,
} from "./usePanel";

type View = "manuscript" | "sheet" | "findings" | "comments" | "result";
const VIEWS: readonly View[] = ["sheet", "findings", "comments", "result"];
const TABS_ID = "score-sheet-tabs";

type SaveLine = { state: "idle" } | { state: "saving" } | { state: "saved"; at: string } | { state: "submitted"; at: string } | { state: "failed"; retry: () => void };

function scrollToRow(criterionId: number | null) {
  if (criterionId === null) return;
  const row = document.getElementById(`sheet-row-${criterionId}`);
  row?.scrollIntoView({ block: "start" });
  row?.focus({ preventScroll: true });
}

export function ScoreSheetPage() {
  const { checkRunId } = useParams<{ checkRunId: string }>();
  const id = Number(checkRunId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  useRouteFocus("Score sheet - VERIDICAL", headingRef);
  const { data: me } = useMe();
  const sheet = useScoreSheet(id);
  const viewer = usePanelistViewer(id);
  const isDocx = viewer.data?.available === true && viewer.data.source_format === "docx";
  const paragraphs = usePanelistParagraphs(id, isDocx);
  const report = usePanelistReport(id);
  const setEntry = useSetSheetEntry(id);
  const acceptAll = useAcceptAllSuggestions(id);
  const submit = useSubmitSheet(id);
  const layout = useReviewWorkspaceCapacity();
  const [params] = useSearchParams();
  // A link can open the desk on a tab (the chair's Record the result).
  const [view, setView] = useState<View>(() => VIEWS.find((name) => name === params.get("tab")) ?? "sheet");
  const [pending, setPending] = useState<ReadonlyMap<number, PendingChange>>(new Map());
  const [reasonErrors, setReasonErrors] = useState<ReadonlyMap<number, string>>(new Map());
  const [save, setSave] = useState<SaveLine>({ state: "idle" });
  // `recorded`: the refusal is the freeze after the chair's result, not a stale revision.
  const [conflict, setConflict] = useState<{ message: string; recorded: boolean } | null>(null);
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const [confirmingAccept, setConfirmingAccept] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [status, setStatus] = useState("");
  const saving = useRef(false);
  const queuedRef = useRef<Map<number, string>>(new Map());
  const [queued, setQueued] = useState<ReadonlyMap<number, string>>(new Map());
  // The level whose save is running, shown as chosen until the save answers.
  const [inFlight, setInFlight] = useState<{ criterionId: number; level: string } | null>(null);
  const [dropped, setDropped] = useState<ReadonlyMap<number, string>>(new Map());
  const [jump, setJump] = useState<{ page: number | null; paragraph: number | null; attempt: number }>({ page: null, paragraph: null, attempt: 0 });

  // The finding last shown on the paper stays marked until another is chosen.
  const [shownFinding, setShownFinding] = useState<number | null>(null);
  // Set when a marker on the paper is clicked: the Findings tab then scrolls to that card.
  const [findingFocus, setFindingFocus] = useState<{ flagId: number | null; attempt: number }>({ flagId: null, attempt: 0 });
  const findingFlags = useMemo(() => (report.data?.flags ?? []).map((flag): FlagSummaryOut => ({
    ...flag, ordinal: flag.ordinal ?? undefined, overridden: flag.overridden ?? false, first_upload_context: false, confirmed_citation_source: flag.confirmed_citation_source ?? false,
  })), [report.data]);
  const findingNumbers = useMemo(() => new Map(findingFlags.map((flag, index) => [flag.id, flag.ordinal ?? index + 1])), [findingFlags]);
  const showManuscriptView = () => { if (!layout.split) setView("manuscript"); };
  const comments = useCommentWorkspace({
    audience: "panelist", checkRunId: id, sourceFormat: viewer.data?.source_format,
    onShowRail: () => setView("comments"), onShowManuscript: showManuscriptView,
  });

  const data = sheet.data;
  const progress = useMemo(() => data ? sheetProgress(data, pending) : null, [data, pending]);
  const busy = setEntry.isPending || acceptAll.isPending || submit.isPending;
  const title = report.data
    ? `${report.data.report.manuscript_group_label}: ${report.data.report.manuscript_original_filename ?? viewer.data?.original_filename ?? "Manuscript"}`
    : viewer.data?.original_filename ?? "Score sheet";

  function noteConflict(error: ApiError) {
    setConflict({ message: error.message, recorded: error.code === RESULT_RECORDED_CODE });
    // A recorded result means the sheet is frozen now; read it again so the
    // rows stop offering to change.
    if (error.code === RESULT_RECORDED_CODE) void sheet.refetch();
  }

  function failed(error: unknown, retry: () => void) {
    if (error instanceof ApiError && error.status === 409) {
      noteConflict(error);
      setSave({ state: "idle" });
      return;
    }
    setSave({ state: "failed", retry });
  }

  function updateQueue(next: Map<number, string>) {
    queuedRef.current = next;
    setQueued(next);
  }

  function forgetDropped(criterionId: number) {
    setDropped((current) => { if (!current.has(criterionId)) return current; const copy = new Map(current); copy.delete(criterionId); return copy; });
  }

  // A save that failed takes the choices made behind it down with it. They
  // are named on their rows instead of vanishing, so nobody believes a level
  // was saved when the radio has quietly gone back.
  function dropQueue() {
    const lost = queuedRef.current;
    if (lost.size === 0) return;
    setDropped((current) => { const copy = new Map(current); for (const [criterionId, level] of lost) copy.set(criterionId, level); return copy; });
    updateQueue(new Map());
  }

  // Applies the choices made while the last save was running, one row at a
  // time, against the revision that save returned.
  function drainQueue(next: PanelSheetOut) {
    const rows = next.sections.flatMap((section) => section.entries);
    while (queuedRef.current.size > 0) {
      const [criterionId, level] = queuedRef.current.entries().next().value as [number, string];
      const rest = new Map(queuedRef.current);
      rest.delete(criterionId);
      updateQueue(rest);
      const fresh = rows.find((row) => row.criterion_id === criterionId);
      if (!fresh || (fresh.level_name === level && fresh.confirmed)) continue;
      if (choose(fresh, level, next.revision)) return;
    }
  }

  function write(entry: SheetEntryOut, level: string | null, reason: string | null, revision = data?.revision) {
    if (revision === undefined) return;
    const attempt = () => write(entry, level, reason, revision);
    saving.current = true;
    setInFlight(level === null ? null : { criterionId: entry.criterion_id, level });
    setSave({ state: "saving" });
    setEntry.mutate({ criterionId: entry.criterion_id, body: { level_name: level, override_reason: reason, expected_revision: revision } }, {
      onSuccess: (next) => {
        saving.current = false;
        setInFlight(null);
        setSave({ state: "saved", at: next.sections.flatMap((section) => section.entries).find((row) => row.criterion_id === entry.criterion_id)?.updated_at ?? new Date().toISOString() });
        setPending((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
        setReasonErrors((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
        drainQueue(next);
      },
      onError: (error) => {
        saving.current = false;
        setInFlight(null);
        dropQueue();
        if (error instanceof ApiError && error.code === "panel_entry_invalid") {
          setSave({ state: "idle" });
          setReasonErrors((current) => new Map(current).set(entry.criterion_id, error.message));
          return;
        }
        failed(error, attempt);
      },
    });
  }

  // Returns whether a save was started.
  function choose(entry: SheetEntryOut, level: string, revision?: number): boolean {
    forgetDropped(entry.criterion_id);
    // A level picked while another save is running waits for it, newest
    // choice per row winning, so the radio the panelist ends on is the one
    // that gets saved.
    if (saving.current) {
      updateQueue(new Map(queuedRef.current).set(entry.criterion_id, level));
      return false;
    }
    // Only a decided suggestion asks for a reason: a level the system was
    // unsure of was never pre-filled, so choosing another is not a change.
    if (hasDecidedSuggestion(entry) && level !== entry.ai_level_name) {
      // A changed level waits here until its reason is written.
      setPending((current) => new Map(current).set(entry.criterion_id, { level, reason: current.get(entry.criterion_id)?.reason ?? "" }));
      return false;
    }
    setPending((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
    write(entry, level, null, revision);
    return true;
  }

  function saveChange(entry: SheetEntryOut) {
    const change = pending.get(entry.criterion_id);
    if (!change) return;
    if (!change.reason.trim()) {
      setReasonErrors((current) => new Map(current).set(entry.criterion_id, "Give a reason for changing the suggested level."));
      document.getElementById(`sheet-row-${entry.criterion_id}`)?.querySelector("textarea")?.focus();
      return;
    }
    write(entry, change.level, change.reason.trim());
  }

  function reload() {
    setConflict(null);
    setPending(new Map());
    setReasonErrors(new Map());
    setDropped(new Map());
    updateQueue(new Map());
    setIncomplete(null);
    void sheet.refetch();
  }

  function openEvidence(anchor: string, flagId?: number) {
    if (flagId !== undefined) setShownFinding(flagId);
    const key = anchorLocationKey(anchor);
    if (!key) return;
    const [kind, value] = key.split(":");
    setJump((current) => ({ page: kind === "page" ? Number(value) : null, paragraph: kind === "paragraph" ? Number(value) : null, attempt: current.attempt + 1 }));
    showManuscriptView();
  }

  function runAcceptAll(sheetData: PanelSheetOut) {
    setConfirmingAccept(false);
    setSave({ state: "saving" });
    acceptAll.mutate(sheetData.revision, {
      onSuccess: (next) => {
        setSave({ state: "saved", at: new Date().toISOString() });
        setStatus(`${progress?.acceptable ?? 0} suggestions accepted. ${next.n_unconfirmed === 0 && next.n_empty === 0 ? "Every row is confirmed." : ""}`.trim());
      },
      onError: (error) => failed(error, () => runAcceptAll(sheetData)),
    });
  }

  function runSubmit(sheetData: PanelSheetOut) {
    submit.mutate(sheetData.revision, {
      onSuccess: () => {
        setSubmitOpen(false);
        setIncomplete(null);
        setStatus("Score sheet submitted.");
        setSave({ state: "submitted", at: new Date().toISOString() });
        // The confirmation is at the top of the sheet; land on it so it is on screen.
        window.requestAnimationFrame(() => {
          summaryRef.current?.focus();
          summaryRef.current?.scrollIntoView?.({ block: "start" });
        });
      },
      onError: (error) => {
        setSubmitOpen(false);
        if (error instanceof ApiError && error.code === "panel_sheet_incomplete") {
          const ids = Array.isArray(error.details.criterion_ids) ? error.details.criterion_ids.filter((value): value is number => typeof value === "number") : [];
          setIncomplete(error.message);
          void sheet.refetch();
          requestAnimationFrame(() => scrollToRow(ids[0] ?? null));
          return;
        }
        if (error instanceof ApiError && error.status === 409) noteConflict(error);
        else setIncomplete(error instanceof ApiError ? error.message : "The score sheet was not submitted. Try again.");
      },
    });
  }

  const header = (
    <PageHeader
      variant="compact"
      title={title}
      titleText={title}
      headingRef={headingRef}
      back={<ActionLink to="/my-sheets" variant="quiet" direction="back">My manuscripts</ActionLink>}
      meta={<>
        {sheet.data?.is_chair && <StatusChip tone="info" icon="panel">You are the chair</StatusChip>}
        <SaveStatus line={save} />
      </>}
    />
  );

  if (sheet.isPending) {
    return <div className="signal-route signal-route--workbench signal-page-flow signal-document-viewer">{header}<Panel><Skeleton label="Loading the score sheet" lines={6} /></Panel></div>;
  }
  if (sheet.isError || !data || !progress) {
    const notYours = sheet.error instanceof ApiError && (sheet.error.status === 404 || sheet.error.status === 403);
    return (
      <div className="signal-route signal-route--workbench signal-page-flow signal-document-viewer">
        {header}
        {notYours ? (
          <Panel flow="copy">
            <p>This score sheet is not part of your access. It may not be assigned to you, or the instructor removed you from this group.</p>
            <div><ActionLink to="/my-sheets" variant="primary">Go to my manuscripts</ActionLink></div>
          </Panel>
        ) : (
          <Alert title="The score sheet could not be loaded" tone="error" role="alert">
            <p>{sheet.error instanceof ApiError && sheet.error.status === 409 ? sheet.error.message : "Your work has not changed."}</p>
            <Button variant="secondary" onClick={() => { void sheet.refetch(); }}>Try again</Button>
          </Alert>
        )}
      </div>
    );
  }

  const blockers = blockingReasons(data, pending, save.state === "failed");
  const blocked = blockers.length > 0;
  const submitted = data.status === "submitted";
  const chair = data.is_chair === true;
  const frozen = data.result_recorded === true || report.data?.result_recorded === true;
  // Only the chair has a Result tab; a link to it from anyone else lands on the sheet.
  const inspectorView: Exclude<View, "manuscript"> = view === "manuscript" || (view === "result" && !chair) ? "sheet" : view;
  const findingCount = report.data?.flags?.length;
  const tabs = [
    ...(layout.split ? [] : [{ id: "manuscript" as const, label: "Manuscript" }]),
    { id: "sheet" as const, label: "Score sheet", count: progress.scored, countLabel: `of ${progress.total} scored` },
    { id: "findings" as const, label: "Findings", count: findingCount, countLabel: findingCount === 1 ? "finding" : "findings" },
    { id: "comments" as const, label: "Comments", count: comments.query.data ? comments.comments.length : undefined, countLabel: comments.comments.length === 1 ? "comment" : "comments", end: !chair },
    ...(chair ? [{ id: "result" as const, label: "Result", end: true }] : []),
  ];
  const activeTab: View = layout.split ? inspectorView : view;
  let rowNumber = 0;

  return (
    <div className="signal-route signal-route--workbench signal-page-flow signal-document-viewer signal-score-sheet">
      {header}
      <p role="status" aria-live="polite" className="signal-visually-hidden">{status}</p>
      <section ref={layout.frame} className="signal-document-workbench" aria-label="Manuscript and score sheet" data-layout={layout.split ? "split" : "single"}>
        <span ref={layout.threshold} className="signal-review-workspace-threshold" aria-hidden="true" />
        {!layout.split && <Tabs tabs={tabs} value={activeTab} onChange={setView} label="Score sheet views" idPrefix={TABS_ID} className="signal-score-sheet__pane-tabs" />}
        <div className="signal-document-grid">
          <div className="signal-document-pane" data-active={layout.split || view === "manuscript"}
            {...(!layout.split ? tabPanelProps(TABS_ID, "manuscript") : {})}>
            <div className="signal-document-original-reader">
              <ManuscriptSourcePane run={id} actor={me?.id} visible={layout.split || view === "manuscript"}
                viewerQuery={viewer} paragraphsQuery={paragraphs} sourceBasePath={`/panel/check-runs/${id}`} reportPath={null}
                regions={viewer.data?.regions ?? []} flags={findingFlags} findingNumbers={findingNumbers} selectedFlagId={shownFinding}
                onSelectFlag={(flagId) => { setShownFinding(flagId); setView("findings"); setFindingFocus((current) => ({ flagId, attempt: current.attempt + 1 })); }}
                requestedPage={jump.page} requestedPageAttempt={jump.attempt}
                requestedParagraph={jump.paragraph} requestedParagraphAttempt={jump.attempt}
                focusSelection={false} commentLayer={comments.layer} />
            </div>
          </div>
          <aside className="signal-document-inspector signal-score-sheet__inspector" data-active={layout.split || view !== "manuscript"}>
            {layout.split && <Tabs tabs={tabs} value={activeTab} onChange={setView} label="Score sheet views" idPrefix={TABS_ID} />}
            <div {...tabPanelProps(TABS_ID, activeTab === "manuscript" ? "sheet" : activeTab)} className="signal-score-sheet__panel">
              {activeTab === "comments" ? <>
                <CommentsRail workspace={comments} headingLevel={2} />
              </>
                : activeTab === "findings" ? <FindingsTab checkRunId={id} report={report} frozen={frozen} selectedFlagId={shownFinding} focusRequest={findingFocus} onShow={(flagId, anchor) => openEvidence(anchor, flagId)} />
                  : activeTab === "result" ? <ResultTab checkRunId={id} sheet={data} report={report} onOpenSheet={() => setView("sheet")} />
                    : <>
                {frozen && <FrozenNotice record={report.data?.report.result} />}
                <div ref={summaryRef} tabIndex={-1} className="signal-score-sheet__summary">
                  {submitted && data.submitted_at && <StatusChip tone="success">Submitted {formatDateTime(data.submitted_at)}</StatusChip>}
                  {/* The same counts as the sentence, drawn: confirmed, waiting
                      for the panelist, and empty rows. A sheet that was never
                      submitted and is now closed has no work left to count. */}
                  {frozen && !submitted ? <p>No score sheet was submitted from you before the result was recorded.</p> : <>
                    <SplitBar parts={sheetProgressParts(progress)} label={`${progress.scored} of ${progress.total} criteria confirmed`} />
                    <p>{progressSentence(progress)}</p>
                  </>}
                  {data.editable && !frozen && progress.acceptable > 0 && !confirmingAccept && (
                    <div>
                      <Button variant="secondary" disabled={busy || pending.size > 0} onClick={() => setConfirmingAccept(true)}>
                        {progress.acceptable === 1 ? "Accept 1 remaining suggestion" : `Accept ${progress.acceptable} remaining suggestions`}
                      </Button>
                      {pending.size > 0 && <p className="signal-field-hint">Save or undo your changed levels first.</p>}
                    </div>
                  )}
                  {confirmingAccept && (
                    <div className="signal-comment-confirm" role="group" aria-label="Accept the remaining suggestions">
                      <p>Keep the suggested level for {progress.acceptable} paper {progress.acceptable === 1 ? "criterion" : "criteria"} you have not reviewed yet? You can still change any of them before you submit. Presentation criteria are not touched.{progress.unsureOpen > 0 && <> {unsureLeftOut(progress.unsureOpen)}</>}</p>
                      <Button variant="primary" busy={acceptAll.isPending} onClick={() => runAcceptAll(data)} autoFocus>
                        {progress.acceptable === 1 ? "Accept 1 suggestion" : `Accept ${progress.acceptable} suggestions`}
                      </Button>
                      <Button variant="secondary" onClick={() => setConfirmingAccept(false)}>Cancel</Button>
                    </div>
                  )}
                </div>
                {conflict && (
                  <Alert title={conflict.recorded ? "The result has been recorded" : "This score sheet changed"} tone="warning" role="alert">
                    <p>{conflict.message}</p>
                    <Button variant="secondary" onClick={reload}>Reload the sheet</Button>
                  </Alert>
                )}
                {data.status === "reopened" && data.reopened_at && (
                  <Alert title="The instructor reopened this sheet" tone="info">
                    <p>Reopened {formatDateTime(data.reopened_at)}. Change what is needed and submit it again.</p>
                  </Alert>
                )}
                {incomplete && <Alert title="The score sheet was not submitted" tone="warning" role="alert"><p>{incomplete}</p></Alert>}
                {data.sections.length === 0 && <p>This score sheet has no criteria with levels, so there is nothing to score.</p>}
                {data.sections.map((section) => (
                  <section key={section.rubric_id} className="signal-score-sheet__section" aria-labelledby={`sheet-section-${section.rubric_id}`}>
                    <div className="signal-score-sheet__section-head">
                      <h3 id={`sheet-section-${section.rubric_id}`}>{section.title}</h3>
                      <SectionPoints section={section} pending={pending} notSubmitted={frozen && !submitted} />
                    </div>
                    {section.entries.length === 0 && <p>No criterion in this rubric has levels, so there is nothing to score here.</p>}
                    {section.entries.map((entry) => {
                      rowNumber += 1;
                      return (
                        <SheetRow key={entry.criterion_id} entry={entry} number={rowNumber} editable={data.editable && !frozen}
                          pending={pending.get(entry.criterion_id)} busy={busy} reasonError={reasonErrors.get(entry.criterion_id) ?? null}
                          queuedLevel={queued.get(entry.criterion_id) ?? (inFlight?.criterionId === entry.criterion_id ? inFlight.level : undefined)} droppedLevel={dropped.get(entry.criterion_id)}
                          onChoose={(level) => choose(entry, level)}
                          onKeep={() => entry.ai_level_name && write(entry, entry.ai_level_name, null)}
                          onReasonChange={(reason) => {
                            setReasonErrors((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
                            setPending((current) => new Map(current).set(entry.criterion_id, { level: current.get(entry.criterion_id)?.level ?? entry.level_name ?? "", reason }));
                          }}
                          onSaveChange={() => saveChange(entry)}
                          onUndo={() => { setPending((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; }); if (entry.ai_level_name && entry.level_name !== entry.ai_level_name) write(entry, entry.ai_level_name, null); }}
                          onOpenEvidence={openEvidence} />
                      );
                    })}
                  </section>
                ))}
                <PanelistReport checkRunId={id} report={report} sheet={data} notSubmitted={frozen && !submitted} />
                {submitted || frozen ? (
                  <SheetFooter>
                    <ActionLink to="/my-sheets" variant="secondary" direction="back">Back to my manuscripts</ActionLink>
                  </SheetFooter>
                ) : (
                  <SubmitBar blockers={blockers} remaining={progress.total - progress.scored}
                    disabled={blocked || busy || !data.editable} onSubmit={() => setSubmitOpen(true)} />
                )}
              </>}
            </div>
          </aside>
        </div>
      </section>
      {comments.selectionPopover}
      {submitOpen && (
        <Dialog
          title="Submit your score sheet?"
          onClose={submit.isPending ? undefined : () => setSubmitOpen(false)}
          initialFocus="title"
          actions={<>
            <Button variant="secondary" onClick={() => setSubmitOpen(false)} disabled={submit.isPending}>Keep editing</Button>
            <Button variant="primary" busy={submit.isPending} onClick={() => runSubmit(data)}>Submit score sheet</Button>
          </>}
        >
          <ul className="signal-score-sheet__summary-list">
            {submitSummaryLines(submitSummary(data)).map((line) => <li key={line}>{line}</li>)}
          </ul>
          <SubmitLevels sections={data.sections} />
          <p>After you submit you cannot change this sheet unless the instructor reopens it.</p>
        </Dialog>
      )}
    </div>
  );
}

/** The bar pinned to the bottom of the sheet. Its height is measured and
 * shared as a custom property, so the page keeps that much room when it
 * scrolls a focused control into view, even when browser zoom makes the bar
 * wrap. Browsers do not always honour that room when focus moves (a
 * scripted focus, or Tab onto a control that is already partly in view), so
 * a control that still ends up under the bar is scrolled clear of it. */
function SheetFooter({ children, onKeyDown, onLeave }: {
  children: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  // Focus or a click went somewhere outside the bar.
  onLeave?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    // A hidden bar measures nothing; the token's one-line height stands in.
    const measure = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height > 0) root.style.setProperty(SHEET_BAR_HEIGHT_VAR, `${height}px`);
      else root.style.removeProperty(SHEET_BAR_HEIGHT_VAR);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => { observer.disconnect(); root.style.removeProperty(SHEET_BAR_HEIGHT_VAR); };
  }, []);
  useEffect(() => {
    const node = ref.current;
    const sheet = node?.parentElement;
    if (!node || !sheet) return;
    let frame = 0;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || node.contains(target)) return;
      cancelAnimationFrame(frame);
      // After the browser's own scroll for the focus move.
      frame = requestAnimationFrame(() => keepClearOfBar(target, node));
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.contains(event.target)) leave.current?.();
    };
    sheet.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelAnimationFrame(frame);
      sheet.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);
  return (
    <div ref={ref} className="signal-score-sheet__footer" onKeyDown={onKeyDown}
      onBlur={(event) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) onLeave?.(); }}>
      {children}
    </div>
  );
}

const SHEET_BAR_HEIGHT_VAR = "--signal-score-sheet-bar-height";

/** Scrolls a focused control up until it, and room for its focus ring, sit
 * above the pinned bar. The room is the bar's own scroll-margin-top, so it
 * comes from the stylesheet's tokens rather than a number here. */
function keepClearOfBar(target: HTMLElement, bar: HTMLElement) {
  const barTop = bar.getBoundingClientRect().top;
  const clearance = parseFloat(getComputedStyle(bar).scrollMarginTop) || 0;
  // A level option draws its focus ring on the whole option, not the hidden radio.
  const shown = target.closest(".signal-level-option") ?? target;
  const overlap = shown.getBoundingClientRect().bottom + clearance - barTop;
  if (overlap <= 0) return;
  scrollerOf(target).scrollBy({ top: overlap });
}

function scrollerOf(element: HTMLElement): Element {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && parent.scrollHeight > parent.clientHeight) return parent;
  }
  return document.scrollingElement ?? document.documentElement;
}

/** One line: where the sheet stands and the submit button. What is still
 * missing opens on demand above the bar, so the bar itself stays short and
 * does not cover the rows being scored. The list closes as soon as focus or
 * a click goes elsewhere, so it never sits over the control being used. */
function SubmitBar({ blockers, remaining, disabled, onSubmit }: {
  blockers: readonly BlockingReason[];
  // Rows not yet confirmed by the panelist.
  remaining: number;
  disabled: boolean;
  onSubmit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const blocked = blockers.length > 0;
  const showList = open && blocked;
  const summary = remaining > 0 ? `${remaining} ${remaining === 1 ? "criterion" : "criteria"} left` : "Not ready to submit";

  function jump(criterionId: number | null) {
    setOpen(false);
    scrollToRow(criterionId);
  }

  return (
    <SheetFooter onLeave={() => setOpen(false)} onKeyDown={(event) => {
      if (event.key === "Escape" && showList) {
        event.stopPropagation();
        setOpen(false);
        toggleRef.current?.focus();
      }
    }}>
      {blocked ? (
        <button ref={toggleRef} type="button" className="signal-score-sheet__left" aria-expanded={showList} aria-controls={listId}
          onClick={() => setOpen((value) => !value)}>
          <SignalIcon name="warning" size={16} />
          <span>{summary}</span>
          <span className="signal-visually-hidden">, show what is left before you can submit</span>
          <SignalIcon name={showList ? "chevron-down" : "chevron-up"} size={16} />
        </button>
      ) : (
        <p className="signal-score-sheet__ready"><SignalIcon name="check-circle" size={16} />Every row is confirmed</p>
      )}
      {blocked && (
        <div id={listId} className="signal-score-sheet__blockers-pop" hidden={!showList}>
          <ul className="signal-score-sheet__blockers" aria-label="Before you can submit">
            {blockers.map((reason) => <li key={reason.text}>
              {reason.criterionId !== null
                ? <button type="button" className="signal-link-button" onClick={() => jump(reason.criterionId)}>{reason.text}</button>
                : <span>{reason.text}</span>}
            </li>)}
          </ul>
        </div>
      )}
      <Button variant="brand" disabled={disabled} onClick={onSubmit}>Submit score sheet</Button>
    </SheetFooter>
  );
}

/** A section's points as the panelist's own: only confirmed rows count. While
 * suggestions are still unconfirmed the total that includes them is named
 * as such, never as the panelist's. */
function SectionPoints({ section, pending, notSubmitted = false }: { section: PanelSheetOut["sections"][number]; pending: ReadonlyMap<number, PendingChange>; notSubmitted?: boolean }) {
  // A sheet that was never submitted and is now closed has no points to rate.
  if (notSubmitted) return <div className="signal-score-sheet__points"><p>Your points: <strong>Not submitted</strong></p></div>;
  const mine = confirmedPoints(section.entries, pending);
  const unconfirmed = section.entries.filter((entry) => entry.level_name !== null && !entry.confirmed).length;
  const complete = section.entries.every((entry) => entry.level_name !== null && entry.confirmed && !pending.has(entry.criterion_id));
  const presentation = section.entries.some((entry) => entry.scope === "presentation");
  return (
    <div className="signal-score-sheet__points">
      <p>
        {complete ? "Your points: " : "Your points so far: "}
        <strong>{points(mine)} of {points(section.max_points)}</strong>
        {presentation && <span className="signal-field-hint"> (including presentation criteria)</span>}
      </p>
      {unconfirmed > 0 && (
        <p className="signal-field-hint">With the {unconfirmed === 1 ? "suggestion" : `${unconfirmed} suggestions`} you have not confirmed yet: {points(section.total_points)} of {points(section.max_points)}</p>
      )}
      {/* The panelist's own confirmed points against the rubric's pass mark.
          A suggestion not yet confirmed is never drawn as theirs. */}
      <PassMarkTrack size="sm" passMark={section.pass_mark} value={ratingOutOf100(mine, section.max_points)}
        text={<PassPositionText value={mine} passMark={section.pass_mark} maxPoints={section.max_points} lead={complete ? "Your points" : "So far"} />} />
    </div>
  );
}

const REPORT_UNCONFIRMED_WORDS = "not yet confirmed";

/** "So far: 6 of 12 points, below the pass mark" with an arrow, then the pass
 * mark itself, so the bar's position is said in words and never by colour. */
function PassPositionText({ value, passMark, maxPoints, lead, unconfirmed = false }: {
  value: number; passMark: number; maxPoints: number; lead: string;
  /** Points nobody has confirmed yet get no above/below wording: saying where
   * they sit against the pass mark would read as a settled result. */
  unconfirmed?: boolean;
}) {
  const position = unconfirmed ? null : passPosition(value, passMark, maxPoints);
  const look = position ? PASS_POSITION_LOOK[position] : null;
  const tail = unconfirmed ? `, ${REPORT_UNCONFIRMED_WORDS}` : look ? `, ${look.word}` : "";
  return (
    <span className="signal-pass-position">
      <span className="signal-pass-position__value">
        {look && <SetupIcon name={look.icon} size={14} />}
        {unconfirmed && <SetupIcon name="warning" size={14} />}
        {lead}: {points(value)} of {points(maxPoints)} points{tail}
      </span>
      <span className="signal-field-hint">{passMarkInPoints(passMark, maxPoints)}</span>
    </span>
  );
}

/** What is being submitted, criterion by criterion: the level as a chip and
 * its points, under each rubric's total. */
function SubmitLevels({ sections }: { sections: PanelSheetOut["sections"] }) {
  let number = 0;
  return (
    <table className="signal-points-table signal-sheet-submit-table">
      <caption className="signal-visually-hidden">The level you are submitting for each criterion</caption>
      <thead><tr><th scope="col">Criterion</th><th scope="col">Your level</th><th scope="col">Points</th></tr></thead>
      {sections.map((section) => (
        <tbody key={section.rubric_id}>
          <tr className="signal-sheet-submit-table__section">
            <th scope="colgroup" colSpan={2}>{section.title}</th>
            <td className="signal-comparison-table__number">{points(section.total_points)} of {points(section.max_points)}</td>
          </tr>
          {section.entries.map((entry) => {
            number += 1;
            return (
              <tr key={entry.criterion_id}>
                <th scope="row" className="signal-sheet-submit-table__criterion">
                  <span className="signal-sheet-submit-table__text">{number}. {entry.text}</span>
                  {/* Same marker as on the sheet row: scored from the defense, not the paper. */}
                  {entry.scope === "presentation" && <StatusChip tone="neutral" icon="panel">Presentation</StatusChip>}
                </th>
                <td>{entry.level_name ? <span className="signal-score-chip">{entry.level_name}</span> : "Not scored"}</td>
                <td className="signal-comparison-table__number">{entry.points === null ? "None" : `${points(entry.points)} of ${points(entry.max_points)}`}</td>
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}

function SaveStatus({ line }: { line: SaveLine }) {
  return (
    <span className="signal-score-sheet__save" role="status" aria-live="polite">
      {line.state === "saving" && "Saving"}
      {line.state === "saved" && `Saved ${formatDateTime(line.at)}`}
      {line.state === "submitted" && `Submitted ${formatDateTime(line.at)}`}
      {line.state === "failed" && <>Not saved. <button type="button" className="signal-link-button" onClick={line.retry}>Try again</button></>}
    </span>
  );
}

type SheetSection = PanelSheetOut["sections"][number];
type ReportSection = NonNullable<ReturnType<typeof usePanelistReport>["data"]>["report"]["rubric_sections"][number];

/** The sheet section a report section belongs to: the same rubric position,
 * or failing that the same title. */
function sheetSectionFor(section: ReportSection, sheet: PanelSheetOut): SheetSection | undefined {
  return sheet.sections.find((item) => item.position === section.position && item.title === section.title)
    ?? sheet.sections.find((item) => item.title === section.title);
}

function PanelistReport({ checkRunId, report, sheet, notSubmitted = false }: { checkRunId: number; report: ReturnType<typeof usePanelistReport>; sheet: PanelSheetOut; notSubmitted?: boolean }) {
  return (
    <Disclosure summary="The system's reading of this manuscript (read only)" variant="boxed" className="signal-score-sheet__report">
      {report.isPending ? <Skeleton label="Loading the report" lines={3} />
        : report.isError || !report.data ? (
          <Alert title="The report could not be loaded" tone="error">
            <p>Your score sheet is not affected.</p>
            <Button variant="secondary" onClick={() => { void report.refetch(); }}>Try again</Button>
          </Alert>
        ) : report.data.withheld_until_submitted ? (
          <div className="signal-group-flow" data-check-run={checkRunId}>
            <Alert title="The system's grades are hidden until you submit your sheet" tone="info">
              <p>The levels and points the system suggested are shown here after you submit, so they cannot steer your own scores.</p>
            </Alert>
            {report.data.report.rubric_sections.map((section) => (
              <section key={section.position} className="signal-copy-flow">
                <h4>{section.title}</h4>
                <ul className="signal-score-sheet__report-list">
                  {section.criteria.map((criterion) => <li key={criterion.criterion_id}>{criterion.text}</li>)}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <div className="signal-group-flow" data-check-run={checkRunId}>
            <p className="signal-field-hint">The system's reading is only a suggestion; your sheet is your own scoring. They are shown side by side and never combined. The panel's points come from the submitted sheets.</p>
            {report.data.report.rubric_sections.map((section) => (
              <ReportSectionCompare key={section.position} section={section} sheetSection={notSubmitted ? undefined : sheetSectionFor(section, sheet)} notSubmitted={notSubmitted} />
            ))}
          </div>
        )}
    </Disclosure>
  );
}

/** One rubric: the panel's points (once sheets are in), the system's
 * suggested points and the panelist's own as bars on the same pass mark, then
 * each criterion with the system's level and the panelist's level side by
 * side. A criterion with no system level says so in a chip instead of
 * leaving a blank. */
function ReportSectionCompare({ section, sheetSection, notSubmitted = false }: { section: ReportSection; sheetSection: SheetSection | undefined; notSubmitted?: boolean }) {
  const reportPoints = section.achieved_points ?? null;
  const max = section.max_points ?? sheetSection?.max_points ?? null;
  // The system's own points are a suggestion, not a result, so the bar is
  // named for that and states no pass-mark position. Only the panel's points
  // say where the manuscript stands.
  const unconfirmed = isSystemSuggestion(section.rating_basis);
  const reportWord = unconfirmed ? "System" : "Report";
  const panelMax = typeof section.panel_max_points === "number" && section.panel_max_points > 0 ? section.panel_max_points : null;
  const panelLook = PASS_STATE_LOOK[section.panel_state ?? "waiting"];
  const mine = sheetSection ? new Map(sheetSection.entries.map((entry) => [entry.criterion_id, entry])) : new Map<number, SheetEntryOut>();
  return (
    <section className="signal-report-compare" aria-labelledby={`report-section-${section.position}`}>
      <h4 id={`report-section-${section.position}`}>{section.title}</h4>
      {((max !== null && max > 0) || panelMax !== null) && (
        <ul className="signal-vis-pass-bars signal-vis-list">
          {panelMax !== null && (
            <li className="signal-vis-pass-bars__row">
              <span className="signal-vis-person"><strong>The panel</strong></span>
              <PassMarkTrack size="sm" passMark={section.pass_mark} value={section.panel_points == null ? undefined : ratingOutOf100(section.panel_points, panelMax)}
                provisional={(section.panel_sheets ?? 0) < (section.panel_assigned ?? 0)}
                text={section.panel_points == null ? "No submitted sheet yet"
                  : `Panel: ${points(section.panel_points)} of ${points(panelMax)} points, from ${section.panel_sheets ?? 0} of ${section.panel_assigned ?? 0} sheets, ${panelLook.word.toLowerCase()}`} />
            </li>
          )}
          {max !== null && max > 0 && (
            <li className="signal-vis-pass-bars__row">
              <span className="signal-vis-person"><strong>{unconfirmed ? "System's suggestion" : "Instructor's report"}</strong></span>
              <PassMarkTrack size="sm" passMark={section.pass_mark} value={reportPoints === null ? undefined : ratingOutOf100(reportPoints, max)}
                text={reportPoints === null ? "No points on the report yet"
                  : <PassPositionText value={reportPoints} passMark={section.pass_mark} maxPoints={max} lead={reportWord} unconfirmed={unconfirmed} />} />
            </li>
          )}
          {notSubmitted && (
            <li className="signal-vis-pass-bars__row">
              <span className="signal-vis-person"><strong>Your sheet</strong></span>
              <span>Not submitted</span>
            </li>
          )}
          {sheetSection && (
            <li className="signal-vis-pass-bars__row">
              <span className="signal-vis-person"><strong>Your sheet</strong></span>
              <PassMarkTrack size="sm" passMark={sheetSection.pass_mark} value={ratingOutOf100(sheetSection.total_points, sheetSection.max_points)}
                text={<PassPositionText value={sheetSection.total_points} passMark={sheetSection.pass_mark} maxPoints={sheetSection.max_points} lead="You" />} />
            </li>
          )}
        </ul>
      )}
      {(section.n_presentation_criteria > 0 || (unconfirmed && section.rating_basis_label)) && (
        <p className="signal-vis-chips">
          {/* The report leaves presentation points out until the panel's are in; the sheet counts them. */}
          {section.n_presentation_criteria > 0 && <IconChip icon="paper">{reportWord}: paper criteria only</IconChip>}
          {unconfirmed && section.rating_basis_label && <IconChip icon="warning" tone="warning">{section.rating_basis_label}</IconChip>}
        </p>
      )}
      <ul className="signal-score-sheet__report-list signal-report-compare__rows">
        {section.criteria.map((criterion) => {
          const entry = mine.get(criterion.criterion_id);
          return (
            <li key={criterion.criterion_id} className="signal-report-compare__row">
              <span className="signal-report-compare__text">{criterion.text}</span>
              <span className="signal-vis-chips">
                {criterion.level
                  ? <IconChip icon="rubric" label={`${reportWord}: ${criterion.level.name}, ${points(criterion.level.points)} of ${points(criterion.level.max_points)} points`}>
                    {reportWord}: {criterion.level.name} · {points(criterion.level.points)} of {points(criterion.level.max_points)}
                  </IconChip>
                  : <IconChip icon="minus">{reportWord}: no level recorded yet</IconChip>}
                {entry && (entry.level_name
                  ? <IconChip icon="pencil" tone="info" label={`You: ${entry.level_name}, ${points(entry.points ?? 0)} of ${points(entry.max_points)} points`}>
                    You: {entry.level_name} · {points(entry.points ?? 0)} of {points(entry.max_points)}
                  </IconChip>
                  : <IconChip icon="minus">You: not scored</IconChip>)}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
