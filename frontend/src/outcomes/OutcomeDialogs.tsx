// Student Outcomes screen (new, V-108): the dialogs for one outcome, one set
// and the file import. Every one is the shared Dialog; nothing here uses a
// native confirm.
import { type FormEvent, useId, useRef, useState } from "react";
import { ApiError } from "../api/client";
import type { ProgramOut, StudentOutcome, StudentOutcomeSet } from "../api/types";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Disclosure } from "../ui/Disclosure";
import { SetupIcon } from "../ui/SetupVisuals";
import { outcomeRowErrors, useImportOutcomeSet } from "./useOutcomes";

export function Field({ label, error, help, children, id }: {
  label: string;
  error?: string;
  help?: string;
  id: string;
  children: React.ReactNode;
}) {
  return (
    <div className="signal-form-field">
      <label htmlFor={id}>{label}</label>
      {help && <p id={`${id}-help`} className="signal-field-hint">{help}</p>}
      {children}
      {error && <p id={`${id}-error`} role="alert" className="signal-field__error">{error}</p>}
    </div>
  );
}

function describedBy(id: string, help: boolean, error: boolean): string | undefined {
  return [help ? `${id}-help` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
}

export interface OutcomeDraft {
  code: string;
  title: string;
  description: string;
}

/** Add or edit one outcome. Codes are compared without case and spaces, the
 * way the server compares them. */
export function OutcomeDialog({ outcome, others, busy, serverError, onSave, onClose }: {
  outcome: StudentOutcome | null;
  others: readonly StudentOutcome[];
  busy: boolean;
  serverError: string | null;
  onSave: (draft: OutcomeDraft) => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState(outcome?.code ?? "");
  const [title, setTitle] = useState(outcome?.title ?? "");
  const [description, setDescription] = useState(outcome?.description ?? "");
  const [attempted, setAttempted] = useState(false);
  const base = useId();
  const normal = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const codeError = !code.trim() ? "Enter a code."
    : others.some((item) => item.id !== outcome?.id && normal(item.code) === normal(code)) ? "This code is already used in this set." : undefined;
  const titleError = !title.trim() ? "Enter a title." : undefined;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    setAttempted(true);
    if (codeError || titleError) return;
    onSave({ code: code.trim(), title: title.trim(), description: description.trim() });
  }

  return (
    <Dialog
      title={outcome ? `Edit ${outcome.code}` : "Add outcome"}
      onClose={busy ? undefined : onClose}
      initialFocus="first-field"
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={busy} onClick={() => submit()}>Save outcome</Button>
      </>}
    >
      <form className="signal-group-flow" onSubmit={submit} noValidate>
        {serverError && <Alert title="The outcome could not be saved" tone="error" role="alert">{serverError}</Alert>}
        <Field id={`${base}-code`} label="Code" error={attempted ? codeError : undefined}>
          <input id={`${base}-code`} className="signal-input" value={code} onChange={(event) => setCode(event.target.value)}
            aria-invalid={attempted && Boolean(codeError) || undefined} aria-describedby={describedBy(`${base}-code`, false, attempted && Boolean(codeError))} />
        </Field>
        <Field id={`${base}-title`} label="Title" error={attempted ? titleError : undefined}>
          <input id={`${base}-title`} className="signal-input" value={title} onChange={(event) => setTitle(event.target.value)}
            aria-invalid={attempted && Boolean(titleError) || undefined} aria-describedby={describedBy(`${base}-title`, false, attempted && Boolean(titleError))} />
        </Field>
        <Field id={`${base}-description`} label="Description (optional)">
          <textarea id={`${base}-description`} className="signal-input" rows={4} value={description} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        {/* Enter in a field submits; the visible buttons sit in the footer. */}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/** Confirm removing one outcome. When criteria carry it, the count is named. */
export function DeleteOutcomeDialog({ outcome, tagCount, busy, serverError, onConfirm, onClose }: {
  outcome: StudentOutcome;
  tagCount: number;
  busy: boolean;
  serverError: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={`Delete ${outcome.code}?`}
      initialFocus="safe-action"
      onClose={busy ? undefined : onClose}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Keep outcome</Button>
        <Button variant="danger" busy={busy} onClick={onConfirm}>Delete outcome</Button>
      </>}
    >
      <div className="signal-dialog-copy">
        {tagCount > 0 ? (
          <p>
            {tagCount} {tagCount === 1 ? "criterion is" : "criteria are"} tagged with {outcome.code}. Deleting it removes the tag
            from {tagCount === 1 ? "it" : "them"}. Reports already recorded keep their roll-up.
          </p>
        ) : (
          <p>No criterion is tagged with {outcome.code}. Reports already recorded keep their roll-up.</p>
        )}
        {serverError && <Alert title="The outcome could not be deleted" tone="error" role="alert">{serverError}</Alert>}
      </div>
    </Dialog>
  );
}

/** Create a set, or rename one and change its program. */
export function SetDialog({ set, programs, busy, serverError, onSave, onClose }: {
  set: StudentOutcomeSet | null;
  programs: readonly ProgramOut[];
  busy: boolean;
  serverError: string | null;
  onSave: (value: { title: string; program_id: number | null }) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(set?.title ?? "");
  const [programId, setProgramId] = useState<string>(set?.program_id ? String(set.program_id) : "");
  const [attempted, setAttempted] = useState(false);
  const base = useId();
  const titleError = !title.trim() ? "Enter a name for the set." : undefined;
  function submit(event?: FormEvent) {
    event?.preventDefault();
    setAttempted(true);
    if (titleError) return;
    onSave({ title: title.trim(), program_id: programId ? Number(programId) : null });
  }
  return (
    <Dialog
      title={set ? "Edit outcome set" : "New outcome set"}
      onClose={busy ? undefined : onClose}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={busy} onClick={() => submit()}>{set ? "Save set" : "Create set"}</Button>
      </>}
    >
      <form className="signal-group-flow" onSubmit={submit} noValidate>
        {serverError && <Alert title="The set could not be saved" tone="error" role="alert">{serverError}</Alert>}
        <Field id={`${base}-title`} label="Name" error={attempted ? titleError : undefined}>
          <input id={`${base}-title`} className="signal-input" value={title} onChange={(event) => setTitle(event.target.value)}
            aria-invalid={attempted && Boolean(titleError) || undefined} aria-describedby={describedBy(`${base}-title`, false, attempted && Boolean(titleError))} />
        </Field>
        <Field id={`${base}-program`} label="Program" help="A set tied to a program can tag only that program's rubrics, and rubrics with no program.">
          <select id={`${base}-program`} className="signal-input" value={programId} onChange={(event) => setProgramId(event.target.value)}
            aria-describedby={`${base}-program-help`}>
            <option value="">No program</option>
            {programs.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

export function DeleteSetDialog({ set, tagCount, busy, serverError, onConfirm, onClose }: {
  set: StudentOutcomeSet;
  tagCount: number | null;
  busy: boolean;
  serverError: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={`Delete ${set.title}?`}
      initialFocus="safe-action"
      onClose={busy ? undefined : onClose}
      actions={<>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Keep set</Button>
        <Button variant="danger" busy={busy} onClick={onConfirm}>{tagCount ? "Delete set and remove tags" : "Delete set"}</Button>
      </>}
    >
      <div className="signal-dialog-copy">
        <p>This deletes the set and its {set.outcomes.length} {set.outcomes.length === 1 ? "outcome" : "outcomes"}. Reports already recorded keep their roll-up.</p>
        {tagCount !== null && tagCount > 0 && (
          <p><strong>{tagCount} criterion {tagCount === 1 ? "tag" : "tags"}</strong> use these outcomes and will be removed from your rubrics.</p>
        )}
        {serverError && <Alert title="The set could not be deleted" tone="error" role="alert">{serverError}</Alert>}
      </div>
    </Dialog>
  );
}

export function ImportRules() {
  return (
    <div className="signal-copy-flow">
      <p>CSV or JSON with three columns: code, title, description. The description may be empty. Each code is used once.</p>
      <table className="signal-points-table signal-import-example">
        <caption className="signal-points-table__caption">Example of the expected columns</caption>
        <thead><tr><th scope="col">code</th><th scope="col">title</th><th scope="col">description</th></tr></thead>
        <tbody>
          <tr><td>SO1</td><td>First outcome title</td><td>What a graduate can do</td></tr>
          <tr><td>SO2</td><td>Second outcome title</td><td></td></tr>
        </tbody>
      </table>
      <p className="signal-field-hint">A JSON file is a list of objects with the keys code, title and description. Nothing is built in; VERIDICAL uses exactly what you upload.</p>
    </div>
  );
}

/** Upload a CSV or JSON file as a new outcome set. Problems the server found
 * are listed row by row, and nothing is saved until the file is clean. */
export function ImportDialog({ programs, onImported, onClose }: {
  programs: readonly ProgramOut[];
  onImported: (set: StudentOutcomeSet) => void;
  onClose: () => void;
}) {
  const importSet = useImportOutcomeSet();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [programId, setProgramId] = useState("");
  const [attempted, setAttempted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const base = useId();
  const rowErrors = outcomeRowErrors(importSet.error);
  const fileError = attempted && !file ? "Choose a CSV or JSON file." : undefined;

  function submit() {
    setAttempted(true);
    if (!file) { fileRef.current?.focus(); return; }
    importSet.mutate({ file, title, programId: programId ? Number(programId) : null }, {
      onSuccess: (set) => onImported(set),
      onError: () => fileRef.current?.focus(),
    });
  }

  return (
    <Dialog
      title="Upload outcomes file"
      size="lg"
      onClose={importSet.isPending ? undefined : onClose}
      actions={<>
        <Button variant="secondary" disabled={importSet.isPending} onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={importSet.isPending} onClick={submit}>Import outcomes</Button>
      </>}
    >
      <div className="signal-group-flow">
        {importSet.isError && (
          <Alert title="This file could not be imported" tone="error" role="alert">
            <p>{importSet.error instanceof ApiError ? importSet.error.message : "Check that it has the columns code, title and description."}</p>
            {rowErrors.length > 0 && (
              <ul className="signal-import-errors">
                {rowErrors.map((item, index) => (
                  <li key={`${item.row}-${item.field}-${index}`}>
                    {item.row !== null ? `Row ${item.row}` : "Whole file"}{item.field ? `, ${item.field}` : ""}: {item.message}
                  </li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        <Field id={`${base}-file`} label="Outcomes file" error={fileError}>
          {/* The file input covers the whole area, so a file can be dropped
              anywhere on it or chosen with the keyboard. */}
          <div className="signal-vis-drop" data-filled={file ? "true" : undefined}>
            <SetupIcon name="upload" size={24} />
            <span className="signal-vis-drop__text">{file ? file.name : "Drop a CSV or JSON file here, or choose one"}</span>
            <input ref={fileRef} id={`${base}-file`} type="file" accept=".csv,.json,text/csv,application/json"
              aria-invalid={Boolean(fileError) || undefined} aria-describedby={describedBy(`${base}-file`, false, Boolean(fileError))}
              onChange={(event) => { setFile(event.target.files?.[0] ?? null); importSet.reset(); }} />
          </div>
        </Field>
        <Disclosure summary="File format and example">
          <ImportRules />
        </Disclosure>
        <Field id={`${base}-title`} label="Name of the new set (optional)" help="Left empty, the set gets a default name you can change later.">
          <input id={`${base}-title`} className="signal-input" value={title} onChange={(event) => setTitle(event.target.value)} aria-describedby={`${base}-title-help`} />
        </Field>
        <Field id={`${base}-program`} label="Program (optional)">
          <select id={`${base}-program`} className="signal-input" value={programId} onChange={(event) => setProgramId(event.target.value)}>
            <option value="">No program</option>
            {programs.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
        </Field>
        <p className="signal-field-hint">The file becomes a new outcome set; an existing set is edited in its table.</p>
      </div>
    </Dialog>
  );
}
