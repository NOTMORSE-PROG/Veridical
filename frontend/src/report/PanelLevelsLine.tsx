// What the panel chose for one criterion, counted from the submitted sheets:
// "Panel: 2 Proficient, 1 Developing. The sheets differ." Counts only, never
// names, and never one sheet standing in for the panel.
import type { PanelCriterionLevels } from "../api/types";

export function panelLevelsText(levels: PanelCriterionLevels | null | undefined): string | null {
  if (!levels || levels.n_scored <= 0) return null;
  const parts = levels.levels.map((level) => `${level.count} ${level.level_name}`).join(", ");
  const verdict = levels.agree === null ? "" : levels.agree ? " The sheets agree." : " The sheets differ.";
  return `Panel: ${parts}.${verdict}`;
}

export function PanelLevelsLine({ levels }: { levels: PanelCriterionLevels | null | undefined }) {
  const text = panelLevelsText(levels);
  return text ? <p className="signal-field-hint signal-panel-levels">{text}</p> : null;
}
