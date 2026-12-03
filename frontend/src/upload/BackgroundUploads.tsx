// V-090: large manuscripts upload and prepare in the background, so the
// instructor can keep working instead of waiting on the upload dialog.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../api/client";
import { directManuscriptUpload, UploadRefusedError, type UploadStatus } from "../api/directManuscriptUpload";
import { UPLOAD_REFUSAL_COPY } from "../domain/uploadRefusal";
import { followUpload, listActiveUploads, startedCheckId } from "../api/uploadTray";
import { StaleUploadContextError, validateIngestReceipt } from "../api/uploadOutcome";
import { useUploadScope, type UploadAttemptScope } from "../auth/useUploadScope";
import { BACKGROUND_UPLOAD_BUSY_RETRY, BACKGROUND_UPLOAD_DISMISSED_KEPT } from "../config/ui";
import { traySummary } from "./traySummary";
import { ActionLink } from "../ui/ActionLink";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { CheckRun, TitlePageProposal } from "../api/types";
import { GroupAssignmentFields } from "../check/GroupAssignmentFields";
import { needsGroup } from "./needsGroup";

export type UploadPhase = "waiting" | "sending" | "preparing" | "done" | "failed";

export interface BackgroundUpload {
  id: string;
  fileName: string;
  size: number;
  phase: UploadPhase;
  percent: number | null;
  // True once the file bytes reached storage; from then on the server keeps
  // preparing even if this tab closes.
  serverOwned: boolean;
  // The server's id for this upload, once it has answered.
  attemptId?: string;
  // The instructor asked for a check to start as soon as the file is ready.
  startsCheck?: boolean;
  manuscriptId?: number;
  checkRunId?: number;
  // The file was ready but the check could not be started; the reason.
  checkStartError?: string;
  // On a refusal: whether the server kept a record of the attempt.
  keptRecord?: boolean;
  error?: string;
  // The group the prepared manuscript was filed under, and what its title
  // page proposed. A manuscript filed under no group asks for one in the
  // tray, since the upload dialog closed before the file was read.
  groupLabel?: string;
  groupProposal?: TitlePageProposal;
  groupConfirmed?: boolean;
}

export interface BackgroundUploadOptions {
  startCheckRubricId?: number;
}

interface BackgroundUploadsValue {
  uploads: BackgroundUpload[];
  // Starting a check on arrival needs the direct upload route.
  canStartCheck: boolean;
  start: (file: File, options?: BackgroundUploadOptions) => void;
  dismiss: (id: string) => void;
}

const BackgroundUploadsContext = createContext<BackgroundUploadsValue | null>(null);

export function useBackgroundUploads() {
  return useContext(BackgroundUploadsContext);
}

const directUpload = () => import.meta.env.VITE_DIRECT_MANUSCRIPT_UPLOAD_ENABLED === "true";
const UNCONFIRMED = "VERIDICAL could not confirm this upload's result. Check Manuscripts for a saved record.";

// Dismissed uploads stay dismissed on this device. Keyed by instructor so a
// shared lab computer never hides one instructor's uploads from another.
const DISMISSED_KEY_PREFIX = "veridical.uploads-dismissed.v1";

function readDismissed(actorId: number): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(`${DISMISSED_KEY_PREFIX}.${actorId}`) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function rememberDismissed(actorId: number, attemptId: string) {
  try {
    // The server only lists the last day's uploads, so a short list is enough.
    const kept = [...new Set([...readDismissed(actorId), attemptId])].slice(-BACKGROUND_UPLOAD_DISMISSED_KEPT);
    window.localStorage.setItem(`${DISMISSED_KEY_PREFIX}.${actorId}`, JSON.stringify(kept));
  } catch {
    // Storage unavailable: the upload may show again after a reload.
  }
}

// What a server status means for a tray row.
function fromStatus(status: UploadStatus): Partial<BackgroundUpload> {
  const checkRunId = startedCheckId(status);
  const checkStartError = status.check_start_error?.trim() || undefined;
  if (status.status === "done") {
    try {
      const receipt = validateIngestReceipt(status.result);
      return { phase: "done", percent: null, serverOwned: true, manuscriptId: receipt.manuscript_id,
        checkRunId, checkStartError, groupLabel: receipt.group_label, groupProposal: receipt.group_proposal };
    } catch {
      return { phase: "failed", percent: null, error: UNCONFIRMED };
    }
  }
  if (status.status === "failed" || status.status === "expired") {
    return { phase: "failed", percent: null, error: status.error?.trim() || "Document processing did not finish.",
      keptRecord: Number.isSafeInteger(status.manuscript_id) && (status.manuscript_id ?? 0) > 0 };
  }
  return { phase: "preparing", percent: null, serverOwned: true };
}

// The upload dialog sends one file, so each new capture retires the one
// before it. Here several files can be on their way at once, so each one
// stays current for as long as the same instructor is signed in.
function sharedAttempt(base: UploadAttemptScope, scope: { isCurrent: () => boolean; verify: (afterPending?: boolean) => Promise<void> }): UploadAttemptScope {
  return {
    actorId: base.actorId,
    isCurrent: scope.isCurrent,
    async verify() { await scope.verify(true); if (!scope.isCurrent()) throw new StaleUploadContextError(); },
    rejectActor: base.rejectActor,
  };
}

export function BackgroundUploadsProvider({ children }: { children: ReactNode }) {
  const scope = useUploadScope("background-uploads");
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<BackgroundUpload[]>([]);
  const files = useRef(new Map<string, { file: File; options: BackgroundUploadOptions }>());
  const restoredFor = useRef<number | null>(null);
  const update = useCallback((id: string, patch: Partial<BackgroundUpload>) =>
    setUploads((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item)), []);

  const settled = useCallback((patch: Partial<BackgroundUpload>) => {
    if (patch.phase !== "done") return;
    void queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
    void queryClient.invalidateQueries({ queryKey: ["stats"] });
    if (patch.checkRunId !== undefined) void queryClient.invalidateQueries({ queryKey: ["check-runs"] });
  }, [queryClient]);

  const run = useCallback(async (id: string, file: File, options: BackgroundUploadOptions, busyAttempt = 0): Promise<void> => {
    const attempt = sharedAttempt(scope.capture(), scope);
    update(id, { phase: "sending", percent: directUpload() ? 0 : null, error: undefined, serverOwned: false });
    try {
      await attempt.verify();
      let last: UploadStatus | undefined;
      const out = directUpload()
        ? await directManuscriptUpload(file, attempt, {
          onProgress: (percent) => update(id, { percent }),
          onPreparing: () => update(id, { phase: "preparing", percent: null, serverOwned: true }),
          onStatus: (status) => { last = status; update(id, { attemptId: status.attempt_id }); },
        }, options.startCheckRubricId === undefined ? {} : { startCheck: { rubricId: options.startCheckRubricId } })
        : await api.post<unknown>("/manuscripts/ingest", (() => { const form = new FormData(); form.append("file", file); return form; })(),
          { "X-Veridical-Expected-Instructor": String(attempt.actorId) });
      const receipt = validateIngestReceipt(out);
      files.current.delete(id);
      const patch: Partial<BackgroundUpload> = { phase: "done", percent: null, serverOwned: true, manuscriptId: receipt.manuscript_id,
        checkRunId: last ? startedCheckId(last) : undefined, checkStartError: last?.check_start_error?.trim() || undefined,
        groupLabel: receipt.group_label, groupProposal: receipt.group_proposal };
      update(id, patch);
      settled(patch);
    } catch (error) {
      // The server takes one streamed transfer at a time; another upload in
      // progress is a reason to wait, not a failure.
      if (error instanceof ApiError && error.code === "document_preparation_busy" && busyAttempt + 1 < BACKGROUND_UPLOAD_BUSY_RETRY.maxAttempts) {
        update(id, { phase: "waiting", percent: null });
        await new Promise((resolve) => setTimeout(resolve, BACKGROUND_UPLOAD_BUSY_RETRY.delayMs));
        if (files.current.has(id)) return run(id, file, options, busyAttempt + 1);
        return;
      }
      update(id, { phase: "failed", percent: null, keptRecord: error instanceof UploadRefusedError ? error.keptManuscriptId !== null : undefined,
        error: error instanceof ApiError ? error.message : "The upload did not finish. Try again, or check Manuscripts for a saved record." });
    }
  }, [scope, update, settled]);

  const start = useCallback((file: File, options: BackgroundUploadOptions = {}) => {
    const id = crypto.randomUUID();
    files.current.set(id, { file, options });
    setUploads((current) => [{ id, fileName: file.name, size: file.size, phase: "sending", percent: null, serverOwned: false,
      startsCheck: options.startCheckRubricId !== undefined }, ...current]);
    void run(id, file, options);
  }, [run]);

  const retry = useCallback((id: string) => {
    const entry = files.current.get(id);
    if (entry) void run(id, entry.file, entry.options);
  }, [run]);

  const dismissAll = useCallback((ids: readonly string[]) => {
    for (const id of ids) {
      files.current.delete(id);
      const attemptId = uploads.find((upload) => upload.id === id)?.attemptId;
      if (attemptId && restoredFor.current !== null) rememberDismissed(restoredFor.current, attemptId);
    }
    setUploads((current) => current.filter((upload) => !ids.includes(upload.id)));
  }, [uploads]);
  const dismiss = useCallback((id: string) => dismissAll([id]), [dismissAll]);

  // A new page shows the uploads that are still preparing on the server, or
  // finished since, even when another tab sent them.
  const { status: scopeStatus, capture, isCurrent: scopeCurrent } = scope;
  useEffect(() => {
    if (!directUpload() || scopeStatus !== "ready" || restoredFor.current !== null) return;
    let actorId: number;
    try { actorId = capture().actorId; } catch { return; }
    restoredFor.current = actorId;
    const owner = { isCurrent: scopeCurrent };
    void listActiveUploads().then((statuses) => {
      if (!owner.isCurrent()) return;
      const dismissed = readDismissed(actorId);
      // A file still waiting for its bytes is being sent by another tab, or
      // was abandoned; this tab cannot tell which, so it shows neither. An
      // expired upload never reached the server (it timed out, or a newer
      // upload of the same file replaced it), so there is nothing to open.
      const shown = statuses.filter((status) => status.status !== "pending" && status.status !== "expired"
        && !dismissed.has(status.attempt_id));
      setUploads((current) => {
        const known = new Set(current.map((item) => item.attemptId).filter(Boolean));
        const added = shown.filter((status) => !known.has(status.attempt_id)).map((status): BackgroundUpload => ({
          id: `server-${status.attempt_id}`, attemptId: status.attempt_id, fileName: status.filename?.trim() || "Manuscript",
          size: Number.isFinite(status.size) ? status.size ?? 0 : 0, phase: "preparing", percent: null, serverOwned: true,
          startsCheck: status.check_requested === true, ...fromStatus(status) }));
        return [...current, ...added];
      });
      for (const status of shown) {
        if (status.status !== "queued" && status.status !== "processing") continue;
        const id = `server-${status.attempt_id}`;
        void followUpload(status, owner.isCurrent, (next) => update(id, fromStatus(next)))
          .then((last) => {
            if (!owner.isCurrent()) return;
            if (last === null) { update(id, { phase: "failed", error: UNCONFIRMED }); return; }
            settled(fromStatus(last));
          })
          .catch(() => { if (owner.isCurrent()) update(id, { phase: "failed", error: UNCONFIRMED }); });
      }
    }).catch(() => {
      // An older server has no upload list; the tray simply starts empty.
    });
  }, [scopeStatus, capture, scopeCurrent, update, settled]);

  // Closing the tab only stops an upload while its bytes are still on the
  // way; after that the server finishes on its own.
  const leaving = uploads.some((item) => (item.phase === "waiting" || item.phase === "sending" || item.phase === "preparing") && !item.serverOwned);
  useEffect(() => {
    if (!leaving) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [leaving]);

  const value = useMemo(() => ({ uploads, canStartCheck: directUpload(), start, dismiss }), [uploads, start, dismiss]);
  const groupConfirmed = useCallback((id: string, label: string | undefined) => {
    update(id, { groupConfirmed: true, groupLabel: label });
    void queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
  }, [update, queryClient]);
  return <BackgroundUploadsContext.Provider value={value}>
    {children}
    {uploads.length > 0 && <UploadTray uploads={uploads} canRetry={(id) => files.current.has(id)} onDismiss={dismiss} onDismissAll={dismissAll} onRetry={retry}
      onGroupConfirmed={groupConfirmed} />}
  </BackgroundUploadsContext.Provider>;
}

function sizeLabel(bytes: number) {
  if (bytes <= 0) return null;
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function stateText(item: BackgroundUpload) {
  switch (item.phase) {
    case "waiting": return "Waiting for another upload to finish. It will start on its own.";
    case "sending": return item.percent === null ? "Sending file" : `Sending file ${item.percent}%`;
    case "preparing": return item.startsCheck
      ? "Preparing: reading the pages. The check starts when this finishes. You can keep working or close this tab."
      : "Preparing: reading the pages. You can keep working or close this tab.";
    case "done":
      if (item.checkRunId !== undefined) return "Ready. The check has started.";
      // The server's reason already says what happened and where to go next.
      if (item.checkStartError) return `Ready. ${item.checkStartError}`;
      return "Ready.";
    case "failed": return item.error;
  }
}

// BUG-558: kept uploads pile up in the corner and cover page actions, so the
// tray can be folded to one line. A new upload unfolds it again.
const TRAY_FOLDED_KEY = "veridical.uploads-tray-folded.v1";

function readFolded() {
  try { return window.localStorage.getItem(TRAY_FOLDED_KEY) === "true"; } catch { return false; }
}

function rememberFolded(folded: boolean) {
  try { window.localStorage.setItem(TRAY_FOLDED_KEY, String(folded)); } catch { /* Not remembered on this device. */ }
}

const isActive = (item: BackgroundUpload) => item.phase === "waiting" || item.phase === "sending" || item.phase === "preparing";

// The page keeps room below its last row for the tray, so nothing ends up
// permanently under it (padding reads this variable).
function useTrayHeight(node: HTMLElement | null) {
  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty("--signal-upload-tray-height", `${Math.ceil(node.getBoundingClientRect().height)}px`));
    observer.observe(node);
    return () => { observer.disconnect(); root.style.removeProperty("--signal-upload-tray-height"); };
  }, [node]);
}

function ChooseGroupDialog({ item, onClose, onDone }: { item: BackgroundUpload; onClose: () => void; onDone: (label: string | undefined) => void }) {
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);
  const [busy, setBusy] = useState(false);
  if (item.manuscriptId === undefined) return null;
  return <Dialog title={`Confirm the group for ${item.fileName}`} size="lg" onClose={busy ? undefined : onClose} actions={<div ref={setActionsTarget} />}>
    <GroupAssignmentFields manuscriptId={item.manuscriptId} initialProposal={item.groupProposal} actionsTarget={actionsTarget} onBusyChange={setBusy}
      onDone={(result) => {
        if (result) onDone("group_label" in result ? result.group_label : undefined);
        else onClose();
      }} />
  </Dialog>;
}

/** A ready upload whose check was started somewhere else (from Manuscripts,
 * or in another tab) reads as started here too, so the tray never keeps
 * offering to start a check that is already running. The check list is
 * read only while such an upload is in the tray. */
function useChecksStartedElsewhere(uploads: readonly BackgroundUpload[]): (item: BackgroundUpload) => BackgroundUpload {
  const waiting = uploads.some((item) => item.phase === "done" && item.checkRunId === undefined && item.manuscriptId !== undefined);
  const runs = useQuery({ queryKey: ["check-runs"], queryFn: () => api.get<CheckRun[]>("/check-runs"), enabled: waiting });
  return (item) => {
    if (item.phase !== "done" || item.checkRunId !== undefined || item.manuscriptId === undefined || !Array.isArray(runs.data)) return item;
    const newest = runs.data.filter((run) => run.manuscript_id === item.manuscriptId).sort((a, b) => b.id - a.id)[0];
    return newest ? { ...item, checkRunId: newest.id, checkStartError: undefined } : item;
  };
}

function UploadTray({ uploads: listed, canRetry, onDismiss, onDismissAll, onRetry, onGroupConfirmed }: {
  uploads: BackgroundUpload[]; canRetry: (id: string) => boolean; onDismiss: (id: string) => void;
  onDismissAll: (ids: readonly string[]) => void; onRetry: (id: string) => void;
  onGroupConfirmed: (id: string, label: string | undefined) => void;
}) {
  const withStartedChecks = useChecksStartedElsewhere(listed);
  const uploads = listed.map(withStartedChecks);
  const [choosingGroup, setChoosingGroup] = useState<string | null>(null);
  const choosing = uploads.find((item) => item.id === choosingGroup);
  const listId = useId();
  const [tray, setTray] = useState<HTMLElement | null>(null);
  useTrayHeight(tray);
  const [foldChoice, setFolded] = useState(readFolded);
  const active = uploads.filter(isActive).length;
  // Folding is for uploads in progress; once all have finished the list
  // shows, so a failed one's Try again is never out of reach.
  const folded = foldChoice && active > 0;
  const seenActive = useRef(active);
  useEffect(() => {
    if (active > seenActive.current) setFolded(false);
    seenActive.current = active;
  }, [active]);
  function toggle() {
    setFolded(!folded);
    rememberFolded(!folded);
  }
  // Closing clears every finished upload at once (each is still on the
  // Manuscripts). One still being sent cannot be put away: it folds to its
  // status line instead, since closing the tab would lose the file.
  const finished = uploads.filter((item) => item.phase === "done" || item.phase === "failed").map((item) => item.id);
  function close() {
    onDismissAll(finished);
    if (active > 0 && !folded) toggle();
  }
  return <aside ref={setTray} className="signal-upload-tray" aria-label="Uploads in progress" data-folded={folded ? "true" : undefined}>
    <div className="signal-upload-tray__header">
      <h2 className="signal-upload-tray__title">Uploads</h2>
      <div className="signal-upload-tray__controls">
        {active > 0 && <Button variant="quiet" aria-expanded={!folded} aria-controls={listId} onClick={toggle}>{folded ? "Show" : "Hide"}</Button>}
        {finished.length > 0 && <Button variant="quiet" onClick={close}
          aria-label={active > 0 ? `Clear ${finished.length} finished ${finished.length === 1 ? "upload" : "uploads"}` : `Close uploads and clear ${finished.length} finished ${finished.length === 1 ? "upload" : "uploads"}`}>
          {active > 0 ? "Clear finished" : <><span aria-hidden="true">{"\u2715"}</span> Close</>}</Button>}
      </div>
    </div>
    {/* Clearing a finished upload only takes it out of this tray. */}
    {finished.length > 0 && !folded && <p className="signal-field-hint">Finished uploads stay under Manuscripts.</p>}
    {/* Folded, the per-upload messages are not on the page, so the summary
        carries what changed. */}
    {folded && <p role="status" aria-live="polite" className="signal-upload-tray__summary">
      {traySummary(uploads).map((part, index) => <span key={part.text} data-attention={part.attention ? "true" : undefined}>
        {index > 0 && " · "}{part.text}</span>)}
    </p>}
    <ul id={listId} hidden={folded}>
      {uploads.map((item) => <li key={item.id} className="signal-upload-tray__item" data-phase={item.phase}
        data-attention={item.phase === "done" && item.checkStartError ? "true" : undefined}>
        <div className="signal-upload-tray__name"><strong>{item.fileName}</strong>{sizeLabel(item.size) && <span>{sizeLabel(item.size)}</span>}</div>
        <p role="status" aria-live="polite" className="signal-upload-tray__state">{stateText(item)}</p>
        {item.phase === "sending" && <progress max={100} value={item.percent ?? undefined} aria-label={`Upload progress for ${item.fileName}`} />}
        {item.phase === "sending" && !item.serverOwned && <p className="signal-field-hint">Keep this tab open until the file is sent.</p>}
        {item.phase === "failed" && item.keptRecord !== undefined && <p className="signal-field-hint">{item.keptRecord ? UPLOAD_REFUSAL_COPY.kept : UPLOAD_REFUSAL_COPY.notKept}</p>}
        {item.phase === "failed" && item.keptRecord && <ActionLink variant="secondary" to="/dashboard">{UPLOAD_REFUSAL_COPY.openDesk}</ActionLink>}
        {item.phase === "failed" && !canRetry(item.id) && <p className="signal-field-hint">Choose the file again in Upload manuscript.</p>}
        {needsGroup(item) && <p className="signal-field-hint">No group is set for this manuscript yet. Confirm which group it belongs to.</p>}
        <div className="signal-upload-tray__actions">
          {needsGroup(item) && <Button variant="secondary" onClick={() => setChoosingGroup(item.id)}>Confirm the group</Button>}
          {item.phase === "done" && item.checkRunId !== undefined && <ActionLink variant="secondary" to={`/checks/${item.checkRunId}`} onClick={() => onDismiss(item.id)}>Open the check</ActionLink>}
          {/* A refused start may still have created the check, so Manuscripts is
              offered instead of a second start. */}
          {item.phase === "done" && item.checkRunId === undefined && item.checkStartError
            && <ActionLink variant="secondary" to="/dashboard">Open Manuscripts</ActionLink>}
          {item.phase === "done" && item.checkRunId === undefined && !item.checkStartError && item.manuscriptId !== undefined
            && <ActionLink variant="secondary" to={`/dashboard?check=${item.manuscriptId}`} onClick={() => onDismiss(item.id)}>Start a check</ActionLink>}
          {item.phase === "failed" && canRetry(item.id) && <Button variant="secondary" onClick={() => onRetry(item.id)}>Try again</Button>}
          {(item.phase === "done" || item.phase === "failed") && <Button variant="quiet" onClick={() => onDismiss(item.id)} aria-label={`Dismiss ${item.fileName}`}>Dismiss</Button>}
        </div>
      </li>)}
    </ul>
    {choosing && <ChooseGroupDialog item={choosing} onClose={() => setChoosingGroup(null)}
      onDone={(label) => { onGroupConfirmed(choosing.id, label); setChoosingGroup(null); }} />}
  </aside>;
}
