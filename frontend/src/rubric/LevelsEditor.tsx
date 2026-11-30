// Screen 4d (V-108): the levels of one criterion, written or corrected by
// hand. A rubric parsed without a scale has no points, no pass mark and
// nothing for the panel to score; this is where the instructor gives it one.
import { useEffect, useId, useRef, useState } from "react";
import type { RubricLevel } from "../api/types";
import { RUBRIC_LEVEL_LIMITS } from "../config/ui";
import { Button } from "../ui/Button";
import { levelProblems, renumber } from "./levelRules";
import { readWrittenScale, type ProposedScale } from "./levelScale";
import { LEVELS_EDITOR_COPY } from "./rubricCopy";

export function LevelsEditor({ criterionKey, criterionLabel, criterionText, levels, onChange, onCopyToAll, onDone, showErrors, canCopy }: {
  criterionKey: string;
  // "criterion 3", for the accessible names of repeated controls.
  criterionLabel: string;
  // The criterion's own wording, which may already spell out a scale.
  criterionText?: string;
  levels: readonly RubricLevel[];
  onChange: (next: RubricLevel[] | null) => void;
  onCopyToAll: () => void;
  onDone: () => void;
  showErrors: boolean;
  // False when this is the rubric's only criterion.
  canCopy: boolean;
}) {
  const base = useId();
  const problems = levelProblems(levels);
  // A blank name or description is only reported once the instructor has
  // left that field, or tried to save: an empty level they just added is
  // not yet a mistake. Rules about the scale as a whole show straight away.
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const touch = (key: string) => setTouched((current) => current.has(key) ? current : new Set(current).add(key));
  const shown = showErrors ? problems : levelProblems(levels.map((level, index) => ({
    ...level,
    name: level.name.trim() || touched.has(`name-${index}`) ? level.name : `\u0000${index}`,
    descriptor: level.descriptor.trim() || touched.has(`descriptor-${index}`) ? level.descriptor : "\u0000",
  })));
  // A level just added takes focus once it is on the page.
  // A scale read from the criterion text, shown for the instructor to accept
  // or dismiss. "none" when the text holds no scale the patterns recognise.
  const [proposal, setProposal] = useState<ProposedScale | "none" | null>(null);
  const focusIndex = useRef<number | null>(null);
  useEffect(() => {
    if (focusIndex.current === null) return;
    document.getElementById(`${base}-name-${focusIndex.current}`)?.focus();
    focusIndex.current = null;
  }, [levels.length, base]);

  // Name, description and points edits keep a parsed level's link to the
  // document; adding, removing or reordering makes the scale the instructor's.
  function edit(index: number, patch: Partial<RubricLevel>) {
    onChange(levels.map((level, at) => at === index ? { ...level, ...patch } : level));
  }
  function restructure(next: RubricLevel[]) {
    // Positions shift, so what was touched no longer lines up with a level.
    setTouched(new Set());
    onChange(next.length ? renumber(next, true) : null);
  }
  function move(index: number, delta: -1 | 1) {
    const next = [...levels];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    restructure(next);
  }
  function add() {
    const top = levels.length ? Math.max(...levels.map((level) => level.points)) : 0;
    focusIndex.current = levels.length;
    restructure([...levels, { level: levels.length + 1, name: "", descriptor: "", points: top + 1, origin: "instructor" }]);
  }

  return (
    <section className="signal-levels-editor" id={`criterion-levels-editor-${criterionKey}`} tabIndex={-1}
      aria-labelledby={`${base}-heading`}>
      <h4 id={`${base}-heading`}>{LEVELS_EDITOR_COPY.heading}<span className="signal-visually-hidden">, {criterionLabel}</span></h4>
      <p className="signal-field-hint">{LEVELS_EDITOR_COPY.intro}</p>
      <p className="signal-field-hint">{LEVELS_EDITOR_COPY.owned}</p>
      {criterionText?.trim() && (
        <div className="signal-levels-editor__read">
          <Button variant="secondary" aria-label={`${LEVELS_EDITOR_COPY.readFromText}, ${criterionLabel}`}
            onClick={() => setProposal(readWrittenScale(criterionText) ?? "none")}>{LEVELS_EDITOR_COPY.readFromText}</Button>
          {proposal === "none" && <p role="status" className="signal-field-hint">{LEVELS_EDITOR_COPY.notFound}</p>}
          {proposal && proposal !== "none" && (
            <section className="signal-levels-editor__proposal" aria-label={`${LEVELS_EDITOR_COPY.foundTitle}, ${criterionLabel}`}>
              <p role="status" className="signal-text-strong">{LEVELS_EDITOR_COPY.foundTitle}: {proposal.levels.length}</p>
              <ol className="signal-levels-editor__chips">
                {proposal.levels.map((level) => (
                  <li key={level.name} className="signal-levels-editor__chip">
                    <span>{level.name}</span>
                    <span className="signal-levels-editor__chip-points">{level.points} {level.points === 1 ? "point" : "points"}</span>
                  </li>
                ))}
              </ol>
              <p className="signal-field-hint">{LEVELS_EDITOR_COPY.foundHint}</p>
              <div className="signal-control-cluster">
                <Button variant="primary" onClick={() => { restructure(proposal.levels); setProposal(null); }}>
                  {/* The two blank starter levels are nothing to replace. */}
                  {levels.some((level) => level.name.trim()) ? LEVELS_EDITOR_COPY.replaceWithFound : LEVELS_EDITOR_COPY.useFound}
                </Button>
                <Button variant="quiet" onClick={() => setProposal(null)}>{LEVELS_EDITOR_COPY.dismissFound}</Button>
              </div>
            </section>
          )}
        </div>
      )}
      {levels.length > 0 && (
        <ol className="signal-levels-editor__list">
          {levels.map((level, index) => {
            const label = `level ${index + 1}, ${criterionLabel}`;
            return (
              <li key={index} className="signal-levels-editor__row">
                <div className="signal-levels-editor__fields">
                  <label className="signal-form-field">
                    <span>Name</span>
                    <input id={`${base}-name-${index}`} className="signal-input" value={level.name} maxLength={RUBRIC_LEVEL_LIMITS.nameMaxChars}
                      aria-label={`Name, ${label}`} onChange={(event) => edit(index, { name: event.target.value })}
                      onBlur={() => touch(`name-${index}`)} />
                  </label>
                  <label className="signal-form-field signal-levels-editor__points">
                    <span>Points</span>
                    <input className="signal-input" inputMode="decimal" value={Number.isFinite(level.points) ? String(level.points) : ""}
                      aria-label={`Points, ${label}`}
                      onChange={(event) => {
                        const raw = event.target.value.trim();
                        if (raw === "" || /^\d*\.?\d*$/.test(raw)) edit(index, { points: raw === "" || raw === "." ? Number.NaN : Number(raw) });
                      }} />
                  </label>
                  <label className="signal-form-field signal-levels-editor__descriptor">
                    <span>Description</span>
                    <textarea className="signal-input" rows={2} value={level.descriptor} maxLength={RUBRIC_LEVEL_LIMITS.descriptorMaxChars}
                      aria-label={`Description, ${label}`} onChange={(event) => edit(index, { descriptor: event.target.value })}
                      onBlur={() => touch(`descriptor-${index}`)} />
                  </label>
                </div>
                <div className="signal-control-cluster">
                  <Button variant="quiet" disabled={index === 0} aria-label={`Move ${label} up`} onClick={() => move(index, -1)}>Move up</Button>
                  <Button variant="quiet" disabled={index === levels.length - 1} aria-label={`Move ${label} down`} onClick={() => move(index, 1)}>Move down</Button>
                  <Button variant="quiet" aria-label={`Remove ${label}`} onClick={() => restructure(levels.filter((_, at) => at !== index))}>Remove</Button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {shown.length > 0 && (
        <ul className="signal-levels-editor__errors" role="alert">
          {shown.map((problem) => <li key={problem} className="signal-field-error">{problem}</li>)}
        </ul>
      )}
      <div className="signal-control-cluster">
        <Button variant="secondary" disabled={levels.length >= RUBRIC_LEVEL_LIMITS.maxCount} onClick={add}
          aria-label={`${LEVELS_EDITOR_COPY.addLevel}, ${criterionLabel}`}>{LEVELS_EDITOR_COPY.addLevel}</Button>
        {canCopy && levels.length >= RUBRIC_LEVEL_LIMITS.minCount && problems.length === 0 && (
          <Button variant="secondary" onClick={onCopyToAll}>{LEVELS_EDITOR_COPY.copyToAll}</Button>
        )}
        {levels.length > 0 && <Button variant="quiet" onClick={() => onChange(null)}
          aria-label={`${LEVELS_EDITOR_COPY.removeAll}, ${criterionLabel}`}>{LEVELS_EDITOR_COPY.removeAll}</Button>}
        <Button variant="quiet" onClick={onDone} aria-label={`${LEVELS_EDITOR_COPY.done} with levels, ${criterionLabel}`}>{LEVELS_EDITOR_COPY.done}</Button>
      </div>
    </section>
  );
}
