// Screen 4m (V-108, D-038, D-040): a rubric's kind and pass mark. Both are
// saved through the criteria save, as the server requires, so they lock with
// the version once a check has used it; a new version is how they change
// after that. The pass mark is the rubric's own scale, never the readiness band.
import { useId, useState } from "react";
import { ApiError } from "../api/client";
import type { Rubric, RubricKind } from "../api/types";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { KIND_LABEL, criteriaBreakdown, formatPoints, taggedCount } from "./rubricFacts";
import { type CriterionEdit, useSaveCriteria } from "./useRubric";
import { readableWeights } from "./weights";

const PASS_MARK_PATTERN = /^\d{1,3}(?:\.\d{1,2})?$/;

function passMarkError(raw: string): string | undefined {
  if (raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!PASS_MARK_PATTERN.test(raw.trim()) || !Number.isFinite(value) || value < 1 || value > 100) {
    return "Enter a pass mark from 1 to 100, with at most two decimals.";
  }
  return undefined;
}

/** The whole criteria list, unchanged, so a kind or pass mark save keeps every
 * criterion as it is. Tags are left out, which keeps them. */
function unchangedCriteria(rubric: Rubric): CriterionEdit[] {
  const weights = readableWeights(rubric.criteria.map((criterion) => criterion.weight));
  return rubric.criteria.map((criterion, index) => ({
    id: criterion.id,
    type: criterion.type,
    text: criterion.text,
    evidence: criterion.evidence,
    weight: weights[index],
    levels: criterion.levels ?? null,
    ...(criterion.scope ? { scope: criterion.scope } : {}),
  }));
}

function lockReason(rubric: Rubric): string | null {
  if (!rubric.is_latest_version) return "A newer version of this rubric exists, so this version's kind and pass mark are fixed.";
  if (rubric.can_edit_criteria === false) {
    return "A check already used this version, so its kind and pass mark are fixed for the reports it produced. Upload a new version to change them; the new version starts with these values.";
  }
  return null;
}

/** Points possible on the paper criteria that carry levels, as the report
 * counts them; presentation criteria are scored apart. */
function paperPointsPossible(rubric: Rubric): number {
  return rubric.criteria
    .filter((criterion) => criterion.scope !== "presentation" && criterion.levels?.length)
    .reduce((total, criterion) => total + Math.max(...(criterion.levels ?? []).map((level) => level.points)), 0);
}

function passMarkHelp(rubric: Rubric, raw: string, invalid: boolean): string {
  const typed = raw.trim();
  if (invalid) return "Whole numbers or up to two decimals, from 1 to 100.";
  const usesDefault = typed === "";
  const value = usesDefault ? (rubric.pass_mark == null ? rubric.effective_pass_mark : undefined) : Number(typed);
  const lead = usesDefault
    ? value !== undefined ? `Uses the default pass mark, ${formatPoints(value)}.` : "Left empty, the default pass mark applies after saving."
    : "Leave it empty to use the default.";
  const possible = paperPointsPossible(rubric);
  if (value === undefined || possible <= 0) return lead;
  return `${lead} Points possible: ${formatPoints(possible)}. A manuscript meets this rubric at ${formatPoints(Math.round(possible * value) / 100)} points or more.`;
}

export function RubricIdentityForm({ rubric }: { rubric: Rubric }) {
  // A fresh form for each saved state, so a save elsewhere never leaves
  // stale values in the fields.
  // The saved message outlives the fresh fields the save itself brings.
  const [status, setStatus] = useState<{ rubricId: number; text: string } | null>(null);
  return <>
    <IdentityFields key={`${rubric.id}:${rubric.revision ?? 0}:${rubric.kind}:${rubric.pass_mark}`} rubric={rubric}
      onSaved={(text) => setStatus({ rubricId: rubric.id, text })} onEdit={() => setStatus(null)} />
    <p role="status" aria-live="polite" className={status?.rubricId === rubric.id ? "signal-field-hint" : "signal-visually-hidden"}>
      {status?.rubricId === rubric.id ? status.text : ""}
    </p>
  </>;
}

function IdentityFields({ rubric, onSaved, onEdit }: { rubric: Rubric; onSaved: (text: string) => void; onEdit: () => void }) {
  const save = useSaveCriteria(rubric.id);
  const savedKind: RubricKind = rubric.kind ?? "general";
  const savedPassMark = rubric.pass_mark === null || rubric.pass_mark === undefined ? "" : formatPoints(rubric.pass_mark);
  const [kind, setKind] = useState<RubricKind>(savedKind);
  const [passMark, setPassMark] = useState(savedPassMark);
  const [attempted, setAttempted] = useState(false);
  const base = useId();
  const locked = lockReason(rubric);
  const error = passMarkError(passMark);
  const kindChanged = kind !== savedKind;
  const passMarkChanged = passMark.trim() !== savedPassMark;
  const changed = kindChanged || passMarkChanged;

  function submit() {
    setAttempted(true);
    onEdit();
    if (error || !changed || locked) return;
    save.mutate({
      criteria: unchangedCriteria(rubric),
      confirm: false,
      ...(rubric.revision !== undefined ? { expected_revision: rubric.revision } : {}),
      ...(kindChanged ? { kind } : {}),
      ...(passMarkChanged ? { pass_mark: passMark.trim() === "" ? null : Number(passMark) } : {}),
    }, {
      onSuccess: () => onSaved("Saved. New checks use this kind and pass mark; reports already recorded keep their earlier values."),
    });
  }

  const saveError = save.error instanceof ApiError
    ? save.error.code === "rubric_changed"
      ? "This rubric changed in another tab or window. Reload the page and try again."
      : save.error.code === "unresolved_rubric_issues"
        ? "This active rubric has items to check on its criteria screen. Check them there before changing its kind or pass mark."
        : save.error.message
    : save.error ? "Nothing was saved. Try again." : null;

  return (
    <div className="signal-rubric-identity signal-group-flow">
      <fieldset className="signal-rubric-identity__row" disabled={Boolean(locked)}>
        <legend>Kind</legend>
        <div className="signal-scope-choice__options">
          {(Object.keys(KIND_LABEL) as RubricKind[]).map((value) => (
            <label key={value}>
              <input type="radio" name={`${base}-kind`} value={value} checked={kind === value} onChange={() => setKind(value)} />
              <span>{KIND_LABEL[value]}</span>
            </label>
          ))}
        </div>
        <p className="signal-field-hint">A student outcome rubric rolls its points up by outcome in the report, and by default is reported only when a check applies several rubrics.</p>
      </fieldset>
      <div className="signal-rubric-identity__row">
        <label htmlFor={`${base}-pass`}>Pass mark</label>
        <div className="signal-rubric-identity__pass">
          <input id={`${base}-pass`} className="signal-input signal-rubric-identity__pass-input" inputMode="decimal" value={passMark}
            disabled={Boolean(locked)} placeholder={rubric.pass_mark == null && rubric.effective_pass_mark !== undefined ? formatPoints(rubric.effective_pass_mark) : undefined}
            aria-invalid={attempted && Boolean(error) || undefined}
            aria-describedby={`${base}-pass-help${attempted && error ? ` ${base}-pass-error` : ""}`}
            onChange={(event) => setPassMark(event.target.value)} />
          <span>out of 100</span>
        </div>
        <p id={`${base}-pass-help`} className="signal-field-hint">{passMarkHelp(rubric, passMark, Boolean(error))}</p>
        {attempted && error && <p id={`${base}-pass-error`} role="alert" className="signal-field__error">{error}</p>}
      </div>
      <dl className="signal-rubric-identity__facts">
        <div><dt>Criteria</dt><dd>{criteriaBreakdown(rubric.criteria)}</dd></div>
        <div><dt>Outcome tags</dt><dd>{taggedCount(rubric.criteria)} of {rubric.criteria.length} criteria tagged</dd></div>
      </dl>
      {locked ? (
        <p className="signal-rubric-identity__lock"><strong>Locked.</strong> {locked}</p>
      ) : (
        <div className="signal-control-cluster">
          <Button variant="primary" busy={save.isPending} disabled={!changed} onClick={submit}>Save changes</Button>
          {!changed && <p className="signal-field-hint">Change the kind or the pass mark to save.</p>}
        </div>
      )}
      {saveError && <Alert title="The rubric could not be saved" tone="error" role="alert">{saveError}</Alert>}
    </div>
  );
}
