// Screen 4c — Upload & parse format (modal, F2.1). The wireframe sketches
// granular per-stage progress (extract / decompose / validate); the
// backend runs that whole pipeline as one request and can't honestly
// report intermediate stages yet, so this shows one real "parsing" state
// instead of inventing a fake step sequence (charter rule 3: never
// present unverified progress as fact).
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ApiError } from "../api/client";
import { isKnownUploadRejection, isUploadFileError, StaleUploadContextError } from "../api/uploadOutcome";
import { useUploadScope } from "../auth/useUploadScope";
import { UploadAttemptNotice, UploadSessionNotice } from "../upload/UploadAttemptNotice";
import { Dialog } from "../ui/Dialog";
import { formatFileSize } from "../domain/fileSize";
import { useUploadRubric } from "./useRubric";
import { RUBRIC_TITLE_MAX_CHARS } from "../config/ui";
import type { RubricKind } from "../api/types";
import { KIND_LABEL, passMarkError } from "./rubricFacts";

interface UploadRubricModalProps {
  onClose: () => void;
  /** Set for the selected family's Upload new version action (screen 4m). */
  familyId?: string;
  familyLabel?: string;
  /** The rubric's current name, kept for a new version unless changed. */
  familyTitle?: string;
}

// A file name without its extension, as a starting name for a new rubric.
function nameFromFile(name: string): string {
  return name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
}

function UploadIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 15V4M12 4l-4 4M12 4l4 4" />
      <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function DocIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function RemoveIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="signal-spin">
      <path d="M20 12a8 8 0 1 0-2.5 5.8" />
      <path d="M20 8v4h-4" />
    </svg>
  );
}

export function UploadRubricModal({ onClose, familyId, familyLabel, familyTitle }: UploadRubricModalProps) {
  const [file, setFile] = useState<File | null>(null);
  // V-108: the name shown in the rubric list and on reports. Starts from the
  // file name (or the rubric's current name for a new version).
  const [name, setName] = useState(familyTitle ?? "");
  const [nameTouched, setNameTouched] = useState(false);
  const nameId = useId();
  // V-108: a new rubric starts as General; a new version keeps its family's
  // kind unless one is chosen here. An empty pass mark means the default
  // (or, for a new version, the family's own).
  const [kind, setKind] = useState<RubricKind | null>(familyId ? null : "general");
  const [passMark, setPassMark] = useState("");
  const [passTried, setPassTried] = useState(false);
  const passError = passMarkError(passMark);
  const kindId = useId();
  const passId = useId();
  const [fieldError, setFieldError] = useState<string | null>(null);
  const upload = useUploadRubric();
  const queryClient = useQueryClient();
  const resetUpload = upload.reset;
  const scope = useUploadScope(familyId);
  const { status: scopeStatus, isCurrent: isScopeCurrent } = scope;
  const [unknownFiles, setUnknownFiles] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const sending = useRef(false);
  const recoveringFocus = useRef(false);
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const receiptHeadingRef = useRef<HTMLHeadingElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const fileInputId = useId();
  const hintId = useId();
  const errorId = useId();

  function checkSession() {
    recoveringFocus.current = true;
    void scope.verify().catch(() => {});
  }
  useEffect(() => {
    if (scopeStatus !== "ready" || !recoveringFocus.current || !isScopeCurrent()) return;
    recoveringFocus.current = false;
    if (document.activeElement === document.body) fileInputRef.current?.focus();
  }, [scopeStatus, isScopeCurrent]);

  // BUG-028: "Continue to review" is `disabled` while `upload.isPending`,
  // which drops focus to <body> per standard browser behavior for a
  // focused element that becomes disabled — a keyboard user then has to
  // re-Tab from the top of the whole document to get back into the
  // still-open dialog. The field-validation path (missing file) never
  // disables the button, so it never loses focus and doesn't need this.
  useEffect(() => {
    if (upload.isError && scopeStatus === "ready" && isScopeCurrent()) errorRef.current?.focus();
  }, [upload.isError, scopeStatus, isScopeCurrent]);

  useEffect(() => {
    if (upload.data && scopeStatus === "ready" && isScopeCurrent()) receiptHeadingRef.current?.focus();
  }, [upload.data, scopeStatus, isScopeCurrent]);

  useEffect(() => {
    if (scopeStatus !== "lost") return;
    setFile(null);
    setUnknownFiles([]);
    resetUpload();
  }, [scopeStatus, resetUpload]);

  useEffect(() => {
    if (unknownFiles.length === 0 || scopeStatus !== "ready" || !isScopeCurrent()) return;
    void queryClient.invalidateQueries({ queryKey: ["rubric-families"] });
    void queryClient.invalidateQueries({ queryKey: ["rubric-versions"] });
    void queryClient.invalidateQueries({ queryKey: ["rubric"] });
  }, [unknownFiles.length, scopeStatus, isScopeCurrent, queryClient]);

  function handleContinue(confirmed = false) {
    setFieldError(null);
    if (!file) {
      setFieldError("Choose a rubric document before continuing.");
      return;
    }
    setPassTried(true);
    if (passError) return;
    if (sending.current || scopeStatus !== "ready" || !isScopeCurrent()) return;
    if (unknownFiles.length > 0 && !confirmed) { setConfirming(true); return; }
    const attempt = scope.capture();
    const submittedFile = file;
    const hadUnknown = unknownFiles.length > 0;
    setConfirming(false);
    sending.current = true;
    upload.mutate({
      file: submittedFile, title: name.trim() || submittedFile.name, familyId, scope: attempt,
      ...(kind ? { kind } : {}),
      ...(passMark.trim() ? { passMark: Number(passMark.trim()) } : {}),
    }, {
      onSuccess(rubric) { if (attempt.isCurrent() && !hadUnknown) navigate(`/rubric/${rubric.id}/review`); },
      onError(error) {
        if (attempt.isCurrent() && !(error instanceof StaleUploadContextError)
          && !isKnownUploadRejection(error, "format")) {
          setUnknownFiles((previous) => [...previous, submittedFile.name]);
        }
      },
      onSettled() { sending.current = false; },
    });
  }

  const serverError =
    upload.error instanceof ApiError
      ? upload.error.message
      : upload.error
        ? "VERIDICAL could not confirm this upload's result. Review your rubric records before starting another attempt."
        : null;
  const message = fieldError ?? serverError;
  const fileError = Boolean(fieldError) || isUploadFileError(upload.error);

  if (scopeStatus === "lost") return <Dialog title={familyId ? "Upload new rubric version" : "Upload rubric"} onClose={onClose}>
    <UploadSessionNotice status={scopeStatus} onClose={onClose} onCheck={checkSession} />
  </Dialog>;

  if (upload.data && unknownFiles.length > 0) return <Dialog title={familyId ? "Upload new rubric version" : "Upload rubric"} onClose={onClose}>
    {scopeStatus !== "ready" && <UploadSessionNotice status={scopeStatus} onClose={onClose}
      onCheck={checkSession} />}
    <fieldset disabled={scopeStatus !== "ready"} hidden={scopeStatus !== "ready"}
      inert={scopeStatus !== "ready"} className={scopeStatus !== "ready" ? "hidden" : "contents"}>
    <div className="signal-group-flow">
      {familyId && familyLabel && <p>New version of <strong>{familyLabel}</strong>.</p>}
      <h3 ref={receiptHeadingRef} tabIndex={-1} className="signal-text-strong">Latest draft confirmed</h3>
      <p>{upload.data.title}, version {upload.data.version}.</p>
      <p>One or more earlier upload results remain unconfirmed. This receipt confirms only the latest attempt.</p>
      <p>Reviewing this draft closes this upload form. Earlier results remain unconfirmed; the selected file and local attempt notices will not be retained after you leave.</p>
      <button type="button" className="signal-link-button" onClick={() => { void scope.verify().then(() => {
        if (isScopeCurrent()) navigate(`/rubric/${upload.data.id}/review`);
      }).catch(() => {}); }}>Review latest draft</button>
      <button type="button" className="signal-link-button" onClick={onClose}>Close form</button>
    </div></fieldset>
  </Dialog>;

  return (
    <Dialog
        title={familyId ? "Upload new rubric version" : "Upload rubric"}
        onClose={upload.isPending ? undefined : onClose} actions={
          scopeStatus !== "ready" ? null : <>
            <button
              type="button"
              onClick={onClose}
              disabled={upload.isPending}
              className="signal-button signal-button--secondary"
            >
              {unknownFiles.length > 0 ? "Close form" : "Cancel"}
            </button>
            <button
              ref={submitRef}
              type="button"
              onClick={() => handleContinue()}
              disabled={upload.isPending}
              className="signal-button signal-button--primary"
            >
              {upload.isPending ? "Parsing" : unknownFiles.length > 0 ? "Start another upload attempt" : "Continue to review"}
            </button>
          </>
        }
      >
        {scopeStatus !== "ready" && <UploadSessionNotice status={scopeStatus} onClose={onClose}
          onCheck={checkSession} />}
        <fieldset disabled={scopeStatus !== "ready"} hidden={scopeStatus !== "ready"}
          inert={scopeStatus !== "ready"} className={scopeStatus !== "ready" ? "hidden" : "contents"}>
        <UploadAttemptNotice kind="format" filenames={unknownFiles} selectedFilename={file?.name} familyId={familyId} confirming={confirming}
          onConfirm={() => handleContinue(true)} onCancel={() => { setConfirming(false); submitRef.current?.focus(); }} />
        <div className="signal-group-flow" aria-busy={upload.isPending}>
          {familyId && familyLabel && <p>New version of <strong>{familyLabel}</strong>.</p>}
          <div className="signal-attached-flow">
            <span className="signal-text-label">Rubric document</span>
            <p id={hintId} className="signal-text-help">
              PDF or DOCX.
            </p>

            <div className="signal-attached-flow">
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                disabled={upload.isPending}
                aria-describedby={fileError ? `${hintId} ${errorId}` : hintId}
                aria-invalid={fileError ? true : undefined}
                onChange={(event) => {
                  const chosen = event.target.files?.[0] ?? null;
                  setFile(chosen);
                  if (chosen && !nameTouched && !familyTitle) setName(nameFromFile(chosen.name));
                  // Choosing a file is the natural "I've addressed the
                  // problem" action -- clear any stale field/server error
                  // immediately rather than leaving the trigger red until
                  // the next Continue click (matches design review's spec:
                  // the "File selected" state has no error styling).
                  setFieldError(null);
                  setConfirming(false);
                  upload.reset();
                }}
                className="file-trigger-input signal-visually-hidden"
              />
              <label
                htmlFor={fileInputId}
                className={upload.isPending
                  ? "signal-button signal-button--secondary is-disabled"
                  : fileError ? "signal-button signal-button--danger-outline" : "signal-button signal-button--secondary"}
              >
                <UploadIcon />
                Choose file
              </label>

              {!file && <span className="signal-text-help">No file chosen yet.</span>}
            </div>
          </div>

          {file && (
            <div className="signal-note signal-inline-row signal-min-0">
              <span className="signal-text-help signal-no-shrink">
                <DocIcon />
              </span>
              <span className="signal-text-label signal-min-0 signal-grow signal-truncate" title={file.name}>
                {file.name}
              </span>
              <span className="signal-text-help signal-no-shrink">
                {formatFileSize(file.size)}
              </span>
              <button
                type="button"
                disabled={upload.isPending}
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  setFile(null);
                  setConfirming(false);
                  fileInputRef.current?.focus();
                }}
                className="signal-icon-button signal-no-shrink"
              >
                <RemoveIcon />
              </button>
            </div>
          )}

          <div className="signal-form-field">
            <label htmlFor={nameId}>Rubric name</label>
            <p id={`${nameId}-help`} className="signal-field-hint">Shown in the rubric list and on reports. You can rename it later on the Rubrics page.</p>
            <input id={nameId} className="signal-input" value={name} maxLength={RUBRIC_TITLE_MAX_CHARS} disabled={upload.isPending}
              aria-describedby={`${nameId}-help`} onChange={(event) => { setName(event.target.value); setNameTouched(true); }} />
          </div>

          <fieldset className="signal-form-field" disabled={upload.isPending}>
            <legend>Kind</legend>
            <div className="signal-scope-choice__options">
              {(Object.keys(KIND_LABEL) as RubricKind[]).map((value) => (
                <label key={value}>
                  <input type="radio" name={`${kindId}-kind`} value={value} checked={kind === value} onChange={() => setKind(value)} />
                  <span>{KIND_LABEL[value]}</span>
                </label>
              ))}
            </div>
            {familyId && <p className="signal-field-hint">Leave unchosen to keep the current kind.</p>}
          </fieldset>

          <div className="signal-form-field">
            <label htmlFor={passId}>Pass mark</label>
            <div className="signal-rubric-identity__pass">
              <input id={passId} className="signal-input signal-rubric-identity__pass-input" inputMode="decimal" value={passMark}
                disabled={upload.isPending} placeholder="Default" aria-describedby={`${passId}-help${passTried && passError ? ` ${passId}-error` : ""}`}
                aria-invalid={passTried && Boolean(passError) || undefined} onChange={(event) => setPassMark(event.target.value)} />
              <span>out of 100</span>
            </div>
            <p id={`${passId}-help`} className="signal-field-hint">{familyId ? "Leave empty to keep the current pass mark." : "Leave empty to use the default."}</p>
            {passTried && passError && <p id={`${passId}-error`} role="alert" className="signal-field__error">{passError}</p>}
          </div>

          {/* role="status" already carries an implicit aria-live="polite" --
              a separate sr-only live region here would double-announce
              the same pending state (found live, V-055). */}
          {upload.isPending && (
            <p role="status" className="signal-text-help signal-inline-row">
              <SpinnerIcon />
              Parsing your document. This can take a few seconds.
            </p>
          )}

          {message && (
            <p
              ref={errorRef}
              id={errorId}
              role="alert"
              tabIndex={-1}
              className="signal-text-error"
            >
              <span className="signal-visually-hidden">Error: </span>
              {message}
            </p>
          )}

          <p className="signal-note signal-note--info">
            If the file cannot be read, you will see why and can try a different one. Every
            successfully parsed rubric goes to your review before anything is confirmed or used.
          </p>
        </div>
        </fieldset>
      </Dialog>
  );
}
