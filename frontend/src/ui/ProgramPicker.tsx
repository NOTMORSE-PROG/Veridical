import { useId } from "react";
import type { ProgramOut } from "../api/types";

/**
 * Which programs a record is for: one checkbox per program, plus "Every
 * program" for a record that is not tied to any. An empty selection IS
 * "Every program", so the two can never disagree: choosing it clears the
 * programs, and choosing a program turns it off. Ticking every listed program
 * is stored as "Every program" too, so a program added later is included.
 * Programs come from the server; nothing here names one.
 */
export function ProgramPicker({ programs, value, onChange, legend, hint, pending, describedBy }: {
  programs: readonly ProgramOut[];
  value: readonly number[];
  onChange: (ids: number[]) => void;
  legend: string;
  hint?: string;
  /** A save is under way: clicks are ignored but focus stays where it is. */
  pending?: boolean;
  describedBy?: string;
}) {
  const hintId = useId();
  const everyProgram = value.length === 0;
  function change(ids: number[]) {
    if (pending) return;
    onChange(ids.length === programs.length ? [] : ids);
  }
  function toggle(id: number) {
    change(value.includes(id) ? value.filter((item) => item !== id) : [...value, id].sort((a, b) => a - b));
  }
  return (
    <fieldset className="signal-program-picker" aria-busy={pending || undefined} aria-describedby={[hint ? hintId : null, describedBy].filter(Boolean).join(" ") || undefined}>
      <legend>{legend}</legend>
      {hint && <p id={hintId} className="signal-field-hint">{hint}</p>}
      <div className="signal-program-picker__options">
        <label className="signal-check-row">
          <input type="checkbox" checked={everyProgram} aria-disabled={pending || undefined} onChange={() => change([])} />
          <span>Every program</span>
        </label>
        {programs.map((program) => (
          <label key={program.id} className="signal-check-row">
            <input type="checkbox" checked={value.includes(program.id)} aria-disabled={pending || undefined} onChange={() => toggle(program.id)} />
            <span>{program.name}</span>
          </label>
        ))}
      </div>
      <p className="signal-field-hint">Choosing every program is the same as Every program: programs added later are included.</p>
    </fieldset>
  );
}
