// Score sheet (/my-sheets/:checkRunId, V-109, spec 4.14; backend V-103).
// The panelist's workbench: the manuscript on one side with their own
// comments, the sheet on the other. Every row is confirmed by the panelist:
// keeping a suggestion, changing it with a reason, scoring a presentation
// row, or one explicit "accept all" for the pre-filled paper rows. Nothing
// is submitted for them, and what the instructor recorded stays hidden
// until they submit.
import { useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { ApiError } from "../api/client";
import type { PanelSheetOut, SheetEntryOut } from "../api/types";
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
import { PassMarkTrack, SplitBar } from "../ui/SetupVisuals";
import { ratingOutOf100, sheetProgressParts } from "./panelVisuals";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/StatusChip";
import { Tabs } from "../ui/Tabs";
import { tabPanelProps } from "../ui/tabIds";
import { CommentsRail } from "./comments/CommentsRail";
import { useCommentWorkspace } from "./comments/useCommentWorkspace";
import { passMarkText } from "../rubric/rubricFacts";
import { points } from "./panelWords";
import { SheetRow } from "./SheetRow";
import { blockingReasons, confirmedPoints, hasDecidedSuggestion, type PendingChange, progressSentence, sheetProgress, submitSummary, unsureLeftOut } from "./sheetLogic";
import {
  useAcceptAllSuggestions, usePanelistParagraphs, usePanelistReport, usePanelistViewer, useScoreSheet, useSetSheetEntry, useSubmitSheet,
} from "./usePanel";

type View = "manuscript" | "sheet" | "comments";
const TABS_ID = "score-sheet-tabs";

type SaveLine = { state: "idle" } | { state: "saving" } | { state: "saved"; at: string } | { state: "failed"; retry: () => void };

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
  const [view, setView] = useState<View>("sheet");
  const [pending, setPending] = useState<ReadonlyMap<number, PendingChange>>(new Map());
  const [reasonErrors, setReasonErrors] = useState<ReadonlyMap<number, string>>(new Map());
  const [save, setSave] = useState<SaveLine>({ state: "idle" });
  const [conflict, setConflict] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const [confirmingAccept, setConfirmingAccept] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [jump, setJump] = useState<{ page: number | null; paragraph: number | null; attempt: number }>({ page: null, paragraph: null, attempt: 0 });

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

  function failed(error: unknown, retry: () => void) {
    if (error instanceof ApiError && error.status === 409) {
      setConflict(error.message);
      setSave({ state: "idle" });
      return;
    }
    setSave({ state: "failed", retry });
  }

  function write(entry: SheetEntryOut, level: string | null, reason: string | null) {
    if (!data) return;
    const attempt = () => write(entry, level, reason);
    setSave({ state: "saving" });
    setEntry.mutate({ criterionId: entry.criterion_id, body: { level_name: level, override_reason: reason, expected_revision: data.revision } }, {
      onSuccess: (next) => {
        setSave({ state: "saved", at: next.sections.flatMap((section) => section.entries).find((row) => row.criterion_id === entry.criterion_id)?.updated_at ?? new Date().toISOString() });
        setPending((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
        setReasonErrors((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
      },
      onError: (error) => {
        if (error instanceof ApiError && error.code === "panel_entry_invalid") {
          setSave({ state: "idle" });
          setReasonErrors((current) => new Map(current).set(entry.criterion_id, error.message));
          return;
        }
        failed(error, attempt);
      },
    });
  }

  function choose(entry: SheetEntryOut, level: string) {
    // Only a decided suggestion asks for a reason: a level the system was
    // unsure of was never pre-filled, so choosing another is not a change.
    if (hasDecidedSuggestion(entry) && level !== entry.ai_level_name) {
      // A changed level waits here until its reason is written.
      setPending((current) => new Map(current).set(entry.criterion_id, { level, reason: current.get(entry.criterion_id)?.reason ?? "" }));
      return;
    }
    setPending((current) => { const copy = new Map(current); copy.delete(entry.criterion_id); return copy; });
    write(entry, level, null);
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
    setIncomplete(null);
    void sheet.refetch();
  }

  function openEvidence(anchor: string) {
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
        headingRef.current?.focus();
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
        if (error instanceof ApiError && error.status === 409) setConflict(error.message);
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
      back={<ActionLink to="/my-sheets" variant="quiet" direction="back">My score sheets</ActionLink>}
      meta={<SaveStatus line={save} />}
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
            <div><ActionLink to="/my-sheets" variant="primary">Go to my score sheets</ActionLink></div>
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
  const inspectorView: Exclude<View, "manuscript"> = view === "comments" ? "comments" : "sheet";
  const tabs = [
    ...(layout.split ? [] : [{ id: "manuscript" as const, label: "Manuscript" }]),
    { id: "sheet" as const, label: "Score sheet", count: progress.scored, countLabel: `of ${progress.total} scored` },
    { id: "comments" as const, label: "Comments", count: comments.query.data ? comments.comments.length : undefined, countLabel: comments.comments.length === 1 ? "comment" : "comments", end: true },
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
                regions={[]} flags={[]} selectedFlagId={null} onSelectFlag={() => undefined}
                requestedPage={jump.page} requestedPageAttempt={jump.attempt}
                requestedParagraph={jump.paragraph} requestedParagraphAttempt={jump.attempt}
                focusSelection={false} commentLayer={comments.layer} />
            </div>
          </div>
          <aside className="signal-document-inspector signal-score-sheet__inspector" data-active={layout.split || view !== "manuscript"}>
            {layout.split && <Tabs tabs={tabs} value={activeTab} onChange={setView} label="Score sheet views" idPrefix={TABS_ID} />}
            <div {...tabPanelProps(TABS_ID, activeTab === "manuscript" ? "sheet" : activeTab)} className="signal-score-sheet__panel">
              {activeTab === "comments" ? <CommentsRail workspace={comments} headingLevel={2} /> : <>
                <div className="signal-score-sheet__summary">
                  {submitted && data.submitted_at && <StatusChip tone="success">Submitted {formatDateTime(data.submitted_at)}</StatusChip>}
                  {/* The same counts as the sentence, drawn: confirmed, waiting
                      for the panelist, and empty rows. */}
                  <SplitBar parts={sheetProgressParts(progress)} label={`${progress.scored} of ${progress.total} criteria confirmed`} />
                  <p>{progressSentence(progress)}</p>
                  {data.editable && progress.acceptable > 0 && !confirmingAccept && (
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
                  <Alert title="This score sheet changed" tone="warning" role="alert">
                    <p>{conflict}</p>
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
                      <SectionPoints section={section} pending={pending} />
                    </div>
                    {section.entries.length === 0 && <p>No criterion in this rubric has levels, so there is nothing to score here.</p>}
                    {section.entries.map((entry) => {
                      rowNumber += 1;
                      return (
                        <SheetRow key={entry.criterion_id} entry={entry} number={rowNumber} editable={data.editable}
                          pending={pending.get(entry.criterion_id)} busy={busy} reasonError={reasonErrors.get(entry.criterion_id) ?? null}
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
                <PanelistReport checkRunId={id} report={report} />
                <div className="signal-score-sheet__footer">
                  {submitted ? (
                    <ActionLink to="/my-sheets" variant="secondary" direction="back">Back to my score sheets</ActionLink>
                  ) : <>
                    {blocked ? (
                      <ul className="signal-score-sheet__blockers" aria-label="Before you can submit">
                        {blockers.map((reason) => <li key={reason.text}>
                          {reason.criterionId !== null
                            ? <button type="button" className="signal-link-button" onClick={() => scrollToRow(reason.criterionId)}>{reason.text}</button>
                            : <span className="signal-field-hint">{reason.text}</span>}
                        </li>)}
                      </ul>
                    ) : <p className="signal-field-hint">Every row is confirmed.</p>}
                    <Button variant="brand" disabled={blocked || busy || !data.editable} onClick={() => setSubmitOpen(true)}>Submit score sheet</Button>
                  </>}
                </div>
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
          <table className="signal-points-table signal-sheet-submit-table">
            <caption className="signal-visually-hidden">Your points per rubric</caption>
            <thead><tr><th scope="col">Rubric</th><th scope="col">Your points</th></tr></thead>
            <tbody>
              {data.sections.map((section) => (
                <tr key={section.rubric_id}><th scope="row">{section.title}</th><td>{points(section.total_points)} of {points(section.max_points)}</td></tr>
              ))}
            </tbody>
          </table>
          {(() => {
            const counts = submitSummary(data);
            return <ul className="signal-score-sheet__summary-list">
              <li>{counts.accepted} {counts.accepted === 1 ? "suggestion" : "suggestions"} accepted</li>
              <li>{counts.changed} {counts.changed === 1 ? "level" : "levels"} you chose instead of the suggestion</li>
              {counts.unsure > 0 && <li>{counts.unsure} {counts.unsure === 1 ? "level" : "levels"} you chose where the system was not sure</li>}
              {counts.chosen > 0 && <li>{counts.chosen} {counts.chosen === 1 ? "level" : "levels"} you chose where there was no suggestion</li>}
              <li>{counts.presentation} presentation {counts.presentation === 1 ? "criterion" : "criteria"} scored</li>
            </ul>;
          })()}
          <p>After you submit you cannot change this sheet unless the instructor reopens it.</p>
        </Dialog>
      )}
    </div>
  );
}

/** A section's points as the panelist's own: only confirmed rows count. While
 * suggestions are still unconfirmed the total that includes them is named
 * as such, never as the panelist's. */
function SectionPoints({ section, pending }: { section: PanelSheetOut["sections"][number]; pending: ReadonlyMap<number, PendingChange> }) {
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
        text={<span className="signal-field-hint">{passMarkText(section.pass_mark, section.max_points)}</span>} />
    </div>
  );
}

function SaveStatus({ line }: { line: SaveLine }) {
  return (
    <span className="signal-score-sheet__save" role="status" aria-live="polite">
      {line.state === "saving" && "Saving"}
      {line.state === "saved" && `Saved ${formatDateTime(line.at)}`}
      {line.state === "failed" && <>Not saved. <button type="button" className="signal-link-button" onClick={line.retry}>Try again</button></>}
    </span>
  );
}

function PanelistReport({ checkRunId, report }: { checkRunId: number; report: ReturnType<typeof usePanelistReport> }) {
  return (
    <Disclosure summary="The report for this manuscript (read only)" variant="boxed" className="signal-score-sheet__report">
      {report.isPending ? <Skeleton label="Loading the report" lines={3} />
        : report.isError || !report.data ? (
          <Alert title="The report could not be loaded" tone="error">
            <p>Your score sheet is not affected.</p>
            <Button variant="secondary" onClick={() => { void report.refetch(); }}>Try again</Button>
          </Alert>
        ) : <div className="signal-group-flow" data-check-run={checkRunId}>
          {report.data.withheld_until_submitted && (
            <Alert title="Recorded grades are hidden until you submit your sheet" tone="info">
              <p>The levels and points the instructor recorded are shown here after you submit, so they cannot steer your own scores.</p>
            </Alert>
          )}
          {report.data.report.rubric_sections.map((section) => (
            <section key={section.position} className="signal-copy-flow">
              <h4>{section.title}</h4>
              {!report.data.withheld_until_submitted && section.achieved_points !== null && section.achieved_points !== undefined && section.max_points !== null && (
                <p>
                  Points on the report: {points(section.achieved_points)} of {points(section.max_points)}
                  {/* The report leaves presentation points out until the panel's are in; the sheet counts them. */}
                  {section.n_presentation_criteria > 0 ? " (paper criteria only)" : ""}
                  {section.rating_basis_label ? `. ${section.rating_basis_label}` : ""}
                </p>
              )}
              <ul className="signal-score-sheet__report-list">
                {section.criteria.map((criterion) => (
                  <li key={criterion.criterion_id}>
                    <span>{criterion.text}</span>
                    {!report.data.withheld_until_submitted && criterion.level && (
                      <span className="signal-field-hint"> Recorded level: {criterion.level.name}, {points(criterion.level.points)} of {points(criterion.level.max_points)} points</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>}
    </Disclosure>
  );
}
