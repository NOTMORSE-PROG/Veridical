// Screen 4m (V-108, D-038, D-040): a rubric's kind and pass mark. Both are
// saved through the criteria save, as the server requires, so they lock with
// the version once a check has used it; a new version is how they change
// after that. The pass mark is the rubric's own scale, never the readiness band.
import { useId, useState } from "react";
import { ApiError } from "../api/client";
import type { Rubric, RubricKind } from "../api/types";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { IconChip, SegmentToggle } from "../ui/SetupVisuals";
import { KIND_LABEL, formatPoints, paperPointsPossible, passMarkError, passMarkText } from "./rubricFacts";
import { type CriterionEdit, useSaveCriteria } from "./useRubric";
import { readableWeights } from "./weights";
import { hasLevelledPaperCriterion } from "./levelRules";
import { NO_LEVELS_TITLE, NO_LEVELS_WARNING } from "./rubricCopy";

const KIND_HELP = "A student outcome rubric rolls its points up by outcome in the report, and by default is reported only when a check applies several rubrics.";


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

/** "= 9 of 12 points", beside the input as it is typed, so the unit "out of
 * 100" is never read without the rubric's own points it stands for. Null
 * while the value is not a pass mark, or the rubric has no points scale. */
function passMarkPointsBeside(rubric: Pick<Rubric, "criteria" | "pass_mark" | "effective_pass_mark" | "points_summary">, raw: string, invalid: boolean): string | null {
  // The panel's total is the one the report and the score sheets use, so it leads when the server sends it.
  const panelTotal = rubric.points_summary?.panel_max_points ?? 0;
  const possible = panelTotal > 0 ? panelTotal : paperPointsPossible(rubric.criteria);
  if (invalid || possible <= 0) return null;
  const typed = raw.trim();
  const value = typed === "" ? (rubric.pass_mark == null ? rubric.effective_pass_mark : undefined) : Number(typed);
  if (value === undefined || !Number.isFinite(value)) return null;
  // Presentation criteria are scored by the panel, not on the paper, so say what the total covers.
  const covers = panelTotal > 0 ? "" : rubric.criteria.some((criterion) => criterion.scope === "presentation") ? " on the paper criteria" : "";
  return `= ${formatPoints(Math.round(possible * value) / 100)} of ${formatPoints(possible)} points${covers}`;
}

function passMarkHelp(rubric: Rubric, raw: string, invalid: boolean): string {
  const typed = raw.trim();
  if (invalid) return "Whole numbers or up to two decimals, from 1 to 100.";
  const possible = rubric.points_summary?.panel_max_points || paperPointsPossible(rubric.criteria);
  if (typed === "") {
    return rubric.pass_mark == null && rubric.effective_pass_mark !== undefined
      ? `Uses the default. ${passMarkText(rubric.effective_pass_mark, possible)}.`
      : "Left empty, the default pass mark applies after saving.";
  }
  return `${passMarkText(Number(typed), possible)}. Leave it empty to use the default.`;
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
      {locked && (
        <div className="signal-vis-lock">
          <IconChip icon="lock" tone="neutral" label="Kind and pass mark are locked">Locked</IconChip>
          <Disclosure summary="Why this is locked">
            <p className="signal-field-hint">{locked}</p>
          </Disclosure>
        </div>
      )}
      <fieldset className="signal-rubric-identity__row" disabled={Boolean(locked)}>
        <legend>Kind</legend>
        <SegmentToggle name={`${base}-kind`} value={kind} onChange={setKind} disabled={Boolean(locked)}
          options={(Object.keys(KIND_LABEL) as RubricKind[]).map((value) => ({
            value, label: KIND_LABEL[value], icon: value === "student_outcome" ? "target" as const : "rubric" as const,
          }))} />
        <Disclosure summary="What a student outcome rubric changes">
          <p className="signal-field-hint">{KIND_HELP}</p>
        </Disclosure>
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
          {/* The help line below says the same in full for screen readers. */}
          {passMarkPointsBeside(rubric, passMark, Boolean(error)) && (
            <span className="signal-rubric-identity__pass-points" aria-hidden="true">{passMarkPointsBeside(rubric, passMark, Boolean(error))}</span>
          )}
        </div>
        {/* A locked pass mark is already drawn above; the line stays for the
            field's description but is not repeated on screen. */}
        <p id={`${base}-pass-help`} className={locked ? "signal-visually-hidden" : "signal-field-hint"}>{passMarkHelp(rubric, passMark, Boolean(error))}</p>
        {rubric.points_summary?.note && <p className="signal-field-hint">{rubric.points_summary.note}</p>}
        {attempted && error && <p id={`${base}-pass-error`} role="alert" className="signal-field__error">{error}</p>}
      </div>
      {!hasLevelledPaperCriterion(rubric.criteria) && (
        <div className="signal-vis-lock">
          <IconChip icon="warning" tone="warning">{NO_LEVELS_TITLE}</IconChip>
          <Disclosure summary="What this means">
            <p className="signal-field-hint">{NO_LEVELS_WARNING}</p>
          </Disclosure>
        </div>
      )}
      {!locked && (
        <div className="signal-control-cluster">
          <Button variant="primary" busy={save.isPending} disabled={!changed} onClick={submit}>Save changes</Button>
          {!changed && <p className="signal-field-hint">Change the kind or the pass mark to save.</p>}
        </div>
      )}
      {saveError && <Alert title="The rubric could not be saved" tone="error" role="alert">{saveError}</Alert>}
    </div>
  );
}
