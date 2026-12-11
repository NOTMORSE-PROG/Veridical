// One criterion on the score sheet (V-109, spec 4.14), in the criterion item
// layout. A paper row shows the AI suggestion as a suggestion, never as a
// decision, then the panelist's own level; a presentation row is scored by
// the panelist alone. A changed level needs a reason before it is saved.
// A level the system was unsure of is shown for reference: the row starts
// empty and "Use this suggestion" chooses it, with no reason needed.
import { type ReactNode, useId, useRef } from "react";
import type { EvidenceItem, SheetEntryOut } from "../api/types";
import { instructorAnchor } from "../domain/sourceAnchor";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { SignalIcon, type SignalIconName } from "../ui/icons";
import { StatusChip } from "../ui/StatusChip";
import { IconChip, SetupIcon } from "../ui/SetupVisuals";
import { rowChip } from "./panelVisuals";
import { PANEL_REASON_MAX_CHARS } from "../config/ui";
import { points } from "./panelWords";
import { SHEET_COPY } from "./panelWords";
import { type PendingChange, type RowState, hasDecidedSuggestion, hasUnsureSuggestion, rowState, rowStateLine } from "./sheetLogic";

// Shown when the stored explanation carries no label of its own. Same
// meaning as the report's label for the same text.
const SUGGESTION_LABEL = "Suggestion from automatic grading. Not checked against the manuscript and not part of your score.";

const STATE_ICON: Record<RowState, SignalIconName> = {
  suggested: "info",
  kept: "check-circle",
  changed: "check-circle",
  changing: "warning",
  empty: "info",
  used: "check-circle",
  scored: "check-circle",
};

function AiSuggestionPanel({ entry, onOpenEvidence, useSuggestion, editable }: { entry: SheetEntryOut; onOpenEvidence: (anchor: string) => void; useSuggestion?: ReactNode; editable: boolean }) {
  const snapshot = entry.ai_snapshot;
  const unsure = hasUnsureSuggestion(entry);
  const level = entry.levels.find((item) => item.name === entry.ai_level_name);
  const top = level ? level.points >= entry.max_points : false;
  const explanation = snapshot?.ai_suggestion;
  const why = snapshot?.reasoning?.trim() || snapshot?.grading_reasoning?.trim() || explanation?.level_rationale?.trim();
  const actions = (explanation?.raise_actions ?? []).filter((action) => action.trim()).slice(0, 3);
  const evidence: EvidenceItem[] = snapshot?.evidence ?? [];
  const injection = unsure && snapshot?.unsure_reason === "injection_suspected";
  const levelText = `${entry.ai_level_name}${entry.ai_points !== null ? ` · ${points(entry.ai_points)} of ${points(entry.max_points)} points` : ""}`;
  return (
    <div className="signal-ai-suggestion" data-confidence={unsure ? "unsure" : "decided"}>
      {/* The surface is the level, how sure the system was and one line.
          The explanation waits behind "Why this suggestion", which does not
          repeat anything already said up here. */}
      <div className="signal-ai-suggestion__head">
        <span className="signal-ai-suggestion__title">{unsure ? SHEET_COPY.unsureTitle : SHEET_COPY.sureTitle}</span>
        <span className="signal-vis-chips">
          {/* An unsure suggestion is not a level the system stands behind, so
              its level is named for what it is, in words and not only for
              screen readers. */}
          {unsure && <span className="signal-ai-suggestion__term" aria-hidden="true">{SHEET_COPY.unsureLevelTerm}:</span>}
          <IconChip icon="target" label={`${unsure ? SHEET_COPY.unsureLevelTerm : "Suggested level"}: ${entry.ai_level_name}${entry.ai_points !== null ? `, ${points(entry.ai_points)} of ${points(entry.max_points)} points` : ""}`}>
            {levelText}
          </IconChip>
          {unsure
            ? <IconChip icon="warning" tone="warning">{SHEET_COPY.unsureChip}</IconChip>
            : <IconChip icon="eye">{SHEET_COPY.sureChip}</IconChip>}
        </span>
      </div>
      {/* Plain ink, not the suggestion panel's yellow uppercase eyebrow, which
          read at about 1.4:1 on this background and shouted a full sentence. */}
      <p className="signal-ai-suggestion__unsure">{injection ? (editable ? SHEET_COPY.unsureInjectionShort : SHEET_COPY.unsureInjectionClosed) : unsure ? (editable ? SHEET_COPY.unsureLineShort : SHEET_COPY.unsureLineClosed) : (editable ? SHEET_COPY.sureLineShort : SHEET_COPY.sureLineClosed)}</p>
      <Disclosure summary="Why this suggestion" summaryLabel={`Why this suggestion: ${entry.text}`}>
        <div className="signal-copy-flow">
          <p className="signal-ai-suggestion__label">{explanation?.label?.trim() || SUGGESTION_LABEL}</p>
          <dl className="signal-ai-suggestion__facts">
            <div>
              <dt>Why this level</dt>
              <dd>{why || "No explanation was recorded for this suggestion."}</dd>
            </div>
            {!top && explanation?.next_level_gap?.trim() && <div><dt>Missing for the next level</dt><dd>{explanation.next_level_gap}</dd></div>}
            {!top && actions.length > 0 && (
              <div><dt>What would raise it</dt><dd><ol className="signal-ai-suggestion__actions">{actions.map((action) => <li key={action}>{action}</li>)}</ol></dd></div>
            )}
          </dl>
          {top && <p className="signal-field-hint">This is the highest level.</p>}
        </div>
      </Disclosure>
      {evidence.length > 0 && (
        <Disclosure summary={`Show quoted evidence (${evidence.length})`} summaryLabel={`Show quoted evidence for: ${entry.text}`}>
          <ul className="signal-sheet-evidence">
            {evidence.map((item, index) => (
              <li key={index}>
                <blockquote className="signal-comment-quote">{item.quote}</blockquote>
                <div className="signal-sheet-evidence__place">
                  <span className="signal-field-hint">{instructorAnchor(item.anchor)}</span>
                  <Button variant="quiet" onClick={() => onOpenEvidence(item.anchor)}
                    aria-label={`Open in manuscript: ${instructorAnchor(item.anchor)}`}>Open in manuscript</Button>
                </div>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      {useSuggestion}
    </div>
  );
}

/** A closed sheet states where a row ended up, and gives no instruction. */
function closedStateLine(entry: SheetEntryOut, state: RowState, pending?: PendingChange): string {
  if (state === "empty") return "Not scored.";
  if (state === "suggested") return "Not confirmed.";
  return rowStateLine(entry, state, pending);
}

export function SheetRow({ entry, number, editable, pending, queuedLevel, droppedLevel, busy, onChoose, onKeep, onReasonChange, onSaveChange, onUndo, onOpenEvidence, reasonError }: {
  entry: SheetEntryOut;
  number: number;
  editable: boolean;
  pending?: PendingChange;
  /** A level chosen but not saved yet: being saved now, or waiting for an earlier save. */
  queuedLevel?: string;
  /** A queued level that was never saved because the save before it failed. */
  droppedLevel?: string;
  busy: boolean;
  onChoose: (level: string) => void;
  onKeep: () => void;
  onReasonChange: (reason: string) => void;
  onSaveChange: () => void;
  onUndo: () => void;
  onOpenEvidence: (anchor: string) => void;
  reasonError: string | null;
}) {
  const ids = useId();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const state = rowState(entry, pending);
  const chosen = queuedLevel ?? pending?.level ?? entry.level_name;
  const presentation = entry.scope === "presentation";
  const hasSuggestion = hasDecidedSuggestion(entry);
  const unsure = hasUnsureSuggestion(entry);
  const useButton = unsure && editable && !pending && entry.level_name !== entry.ai_level_name
    ? <div className="signal-control-cluster"><Button variant="secondary" busy={busy} onClick={() => onChoose(entry.ai_level_name!)}
      aria-label={`${SHEET_COPY.useSuggestion}: ${entry.ai_level_name}, criterion ${number}`}>{SHEET_COPY.useSuggestion}</Button></div>
    : undefined;
  const levels = [...entry.levels].sort((a, b) => b.points - a.points);
  const showReason = state === "changing" || (state === "changed" && editable);
  const chip = rowChip(state);

  return (
    <article id={`sheet-row-${entry.criterion_id}`} tabIndex={-1} className="signal-sheet-row" aria-labelledby={`${ids}-title`}
      data-state={state}>
      <header className="signal-sheet-row__head">
        <span className="signal-sheet-row__number" aria-hidden="true">{number}</span>
        <h4 id={`${ids}-title`} className="signal-sheet-row__title">
          <span className="signal-visually-hidden">Criterion {number}: </span>{entry.text}
        </h4>
        <span className="signal-vis-chips">
          <StatusChip tone="neutral" icon={presentation ? "panel" : "sheets"}>{presentation ? "Presentation" : "Paper"}</StatusChip>
          {/* Where the row stands, readable while scrolling: only a level the
              panelist chose or kept is ever marked confirmed. */}
          <IconChip icon={chip.icon} tone={chip.tone}>{chip.word}</IconChip>
        </span>
      </header>
      {presentation ? <p>Score this from the defense. No suggestion is given.</p>
        : hasSuggestion || unsure ? <AiSuggestionPanel entry={entry} onOpenEvidence={onOpenEvidence} useSuggestion={useButton} editable={editable} />
          : <p>{editable ? "No suggestion was recorded for this criterion. Choose the level yourself." : "No suggestion was recorded for this criterion."}</p>}

      {editable ? (
        <fieldset className="signal-level-picker">
          <legend>Your level<span className="signal-visually-hidden"> for criterion {number}</span></legend>
          <div className="signal-level-picker__options">
            {levels.map((level) => {
              const checked = chosen === level.name;
              const suggested = level.name === entry.ai_level_name;
              return (
                <label key={level.name} className={checked ? "signal-level-option is-checked" : "signal-level-option"}>
                  {/* Not disabled while a level saves: disabling the focused
                      radio drops keyboard focus to the page, so every arrow
                      key would throw the panelist out of the group. A choice
                      made during a save is held and saved right after it. */}
                  <input type="radio" name={`${ids}-level`} value={level.name} checked={checked}
                    onChange={() => {
                      onChoose(level.name);
                      // A different level from the suggestion needs its reason next.
                      if (hasSuggestion && !suggested) requestAnimationFrame(() => reasonRef.current?.focus());
                    }} />
                  <span className="signal-level-option__points">{points(level.points)}</span>
                  <span className="signal-level-option__name">{level.name}</span>
                  {suggested && (
                    <span className="signal-level-option__suggested signal-vis-option-mark" data-unsure={unsure ? "true" : undefined}>
                      <SetupIcon name={unsure ? "warning" : "target"} size={14} />{unsure ? SHEET_COPY.unsureOptionTag : "Suggested"}
                    </span>
                  )}
                  {checked && <SignalIcon name="check" size={16} />}
                  {level.descriptor && <span className="signal-level-option__descriptor">{level.descriptor}</span>}
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <p className="signal-sheet-row__readonly"><strong>Your level:</strong> {entry.level_name ? `${entry.level_name}, ${points(entry.points ?? 0)} of ${points(entry.max_points)} points` : "Not scored"}</p>
      )}

      <p className="signal-sheet-row__state" role="status">
        <SignalIcon name={STATE_ICON[state]} size={16} />
        <span>{editable ? rowStateLine(entry, state, pending) : closedStateLine(entry, state, pending)}</span>
      </p>

      {editable && droppedLevel && (
        <p className="signal-sheet-row__state signal-field__error" role="alert">
          <SignalIcon name="warning" size={16} />
          <span>{droppedLevel} was not saved because the save before it did not go through. Choose it again.</span>
        </p>
      )}

      {!editable && entry.override_reason &&<p><strong>Your reason:</strong> {entry.override_reason}</p>}

      {editable && showReason && (
        <div className="signal-field">
          <label htmlFor={`${ids}-reason`}>Reason for the change</label>
          <textarea ref={reasonRef} id={`${ids}-reason`} className="signal-input" rows={3} maxLength={PANEL_REASON_MAX_CHARS}
            value={pending?.reason ?? entry.override_reason ?? ""}
            onChange={(event) => onReasonChange(event.target.value)}
            aria-invalid={reasonError ? true : undefined}
            aria-describedby={reasonError ? `${ids}-reason-error` : undefined} />
          {reasonError && <p id={`${ids}-reason-error`} className="signal-field__error" role="alert">{reasonError}</p>}
        </div>
      )}

      {editable && (
        <div className="signal-control-cluster">
          {state === "suggested" && <Button variant="secondary" busy={busy} onClick={onKeep}>Keep suggestion</Button>}
          {state === "changing" && <Button variant="secondary" busy={busy} onClick={onSaveChange}>Save change</Button>}
          {(state === "changing" || state === "changed") && <Button variant="quiet" disabled={busy} onClick={onUndo}>Use suggestion again</Button>}
        </div>
      )}
    </article>
  );
}
