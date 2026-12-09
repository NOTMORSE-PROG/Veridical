// The instructor's outcome sets as cards (V-108): each shows the codes it
// holds and how many criteria are tagged with them, so a set is recognised
// at a glance instead of by its name in a list. The selected card is the
// one whose outcomes the table below edits. A card holds three things: the
// name, the codes and the program and count chips.
import type { StudentOutcomeSetSummary } from "../api/types";
import { ProgramChips } from "../ui/ProgramChips";
import { IconChip } from "../ui/SetupVisuals";
import { shownCodes, taggedCriteriaLabel } from "./outcomeLabel";
import { useOutcomeSet } from "./useOutcomes";

function SetCard({ set, current, onSelect }: { set: StudentOutcomeSetSummary; current: boolean; onSelect: () => void }) {
  // The list carries counts only; the codes come from the set itself.
  const detail = useOutcomeSet(set.id);
  const codes = shownCodes((detail.data?.outcomes ?? []).map((outcome) => outcome.code));
  return (
    <li>
      <button type="button" className="signal-vis-card signal-vis-set-card" aria-current={current ? "true" : undefined} onClick={onSelect}>
        <span className="signal-vis-card__title">{set.title}</span>
        {set.outcome_count === 0 ? <span className="signal-vis-plain">No outcomes yet</span>
          : detail.isPending ? <span className="signal-vis-plain">Loading codes</span>
            : detail.isError ? <span className="signal-vis-plain">{set.outcome_count} {set.outcome_count === 1 ? "outcome" : "outcomes"}</span>
              : (
                <span className="signal-vis-codes" aria-label={`${set.outcome_count} ${set.outcome_count === 1 ? "outcome" : "outcomes"}`}>
                  {codes.shown.map((code) => <span key={code} className="signal-vis-code">{code}</span>)}
                  {codes.more > 0 && <span className="signal-vis-plain">and {codes.more} more</span>}
                </span>
              )}
        {/* A card keeps its name, its codes, and chips for the program and the one count. */}
        <span className="signal-vis-chips">
          <ProgramChips program={set.program} empty="Program not set" />
          <IconChip icon="tag">{taggedCriteriaLabel(set.tagged_criteria_count)}</IconChip>
        </span>
      </button>
    </li>
  );
}

export function OutcomeSetCards({ sets, selectedId, onSelect }: {
  sets: readonly StudentOutcomeSetSummary[];
  selectedId: number | undefined;
  onSelect: (id: number) => void;
}) {
  return (
    <ul className="signal-vis-card-grid signal-vis-list" aria-label="Outcome sets">
      {sets.map((set) => <SetCard key={set.id} set={set} current={set.id === selectedId} onSelect={() => onSelect(set.id)} />)}
    </ul>
  );
}
