// Screen 4d (V-108, backend V-101): the Student Outcomes one criterion counts
// toward. Chosen outcomes are removable chips showing the code, with the
// full title in the accessible name; "Add outcome" lists the rest by set.
import { useId } from "react";
import { Link } from "react-router";
import type { CriterionOutcomeTag, StudentOutcomeSet } from "../api/types";
import { SignalIcon } from "../ui/icons";
import { IconChip } from "../ui/SetupVisuals";
import { outcomeOptionLabel } from "../outcomes/outcomeLabel";

export interface OutcomeSetsState {
  data: StudentOutcomeSet[] | undefined;
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
}

export function OutcomeTagField({ criterionLabel, value, known, sets, onChange, disabled = false }: {
  // "criterion 3", for accessible names that say which card a control is on.
  criterionLabel: string;
  value: readonly number[];
  // The criterion's saved tags, so a tag from a set this list does not hold
  // (another program's) still shows its code.
  known: readonly CriterionOutcomeTag[];
  sets: OutcomeSetsState;
  onChange: (next: number[]) => void;
  disabled?: boolean;
}) {
  const labelId = useId();
  const selectId = useId();
  const all = (sets.data ?? []).flatMap((set) => set.outcomes.map((outcome) => ({ ...outcome, setTitle: set.title })));
  const setTitle = (setId: number | undefined) => (sets.data ?? []).find((set) => set.id === setId)?.title;
  // Code and set together, so two sets that both have "SO1" never read alike.
  const describe = (id: number) => {
    const listed = all.find((item) => item.id === id);
    if (listed) return { code: outcomeOptionLabel(listed.code, listed.setTitle), title: listed.title };
    const tag = known.find((item) => item.id === id);
    return tag ? { code: outcomeOptionLabel(tag.code, setTitle(tag.so_set_id)), title: tag.title } : { code: `Outcome ${id}`, title: "" };
  };
  return (
    <div className="signal-outcome-tags" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="signal-outcome-tags__label">Student outcomes</span>
      {value.length > 0 && (
        <ul className="signal-outcome-tags__chips">
          {value.map((id) => {
            const outcome = describe(id);
            const name = outcome.title ? `${outcome.code}, ${outcome.title}` : outcome.code;
            return (
              <li key={id}>
                <button type="button" className="signal-outcome-tag" title={name} disabled={disabled}
                  aria-label={`Remove ${name} from ${criterionLabel}`} onClick={() => onChange(value.filter((item) => item !== id))}>
                  <span>{outcome.code}</span>
                  <SignalIcon name="cross-circle" size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {sets.isPending ? (
        <p className="signal-field-hint">Loading outcomes</p>
      ) : sets.isError ? (
        <p className="signal-field-hint">
          Outcomes could not be loaded.{" "}
          <button type="button" className="signal-text-link" onClick={sets.refetch}>Try again</button>
        </p>
      ) : all.length === 0 ? (
        <p className="signal-field-hint">No outcome set yet. <Link to="/outcomes" className="signal-text-link">Open Student Outcomes</Link></p>
      ) : (
        <>
          <label htmlFor={selectId} className="signal-visually-hidden">Add outcome to {criterionLabel}</label>
          <select id={selectId} className="signal-input signal-input--auto" value="" disabled={disabled}
            onChange={(event) => {
              const id = Number(event.target.value);
              if (id && !value.includes(id)) onChange([...value, id]);
            }}>
            <option value="">Add outcome</option>
            {(sets.data ?? []).map((set) => {
              const left = set.outcomes.filter((outcome) => !value.includes(outcome.id));
              if (left.length === 0) return null;
              return (
                <optgroup key={set.id} label={set.title}>
                  {left.map((outcome) => <option key={outcome.id} value={outcome.id}>{outcomeOptionLabel(outcome.code, set.title)}: {outcome.title}</option>)}
                </optgroup>
              );
            })}
          </select>
          {/* The consequence stays on the card, as a chip rather than a sentence. */}
          {value.length === 0 && (
            <IconChip icon="tag" label="No outcome tag. Untagged criteria are left out of the outcome roll-up.">No outcome tag: left out of the roll-up</IconChip>
          )}
        </>
      )}
    </div>
  );
}
