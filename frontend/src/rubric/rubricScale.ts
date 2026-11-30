// What the rubric pictures draw, worked out from the rubric's own criteria:
// the scale its levels form, how its criteria split between the paper and
// the presentation, and how many carry an outcome tag. Kept apart from the
// components so the mapping can be tested without rendering anything.
import type { Criterion, RubricLevel } from "../api/types";
import { RUBRIC_LEVEL_LIMITS } from "../config/ui";
import type { LevelStep, SplitPart } from "../ui/SetupVisuals";

export interface RubricScale {
  // The levels of the first paper criterion that has a scale, lowest first.
  levels: LevelStep[];
  // How many paper criteria have a scale at all.
  levelled: number;
  // Whether every levelled paper criterion uses these same names and points.
  shared: boolean;
}

function steps(levels: readonly RubricLevel[]): LevelStep[] {
  return [...levels].sort((a, b) => a.points - b.points).map((level) => ({ name: level.name, points: level.points }));
}

function sameSteps(a: readonly LevelStep[], b: readonly LevelStep[]): boolean {
  return a.length === b.length && a.every((step, index) => step.name === b[index].name && step.points === b[index].points);
}

/** The scale a rubric card can draw, or null when no paper criterion has
 * levels (the same test that decides whether the rubric has points). */
export function rubricScale(criteria: readonly Pick<Criterion, "levels" | "scope">[]): RubricScale | null {
  const levelled = criteria
    .filter((criterion) => criterion.scope !== "presentation" && (criterion.levels?.length ?? 0) >= RUBRIC_LEVEL_LIMITS.minCount)
    .map((criterion) => steps(criterion.levels ?? []));
  if (levelled.length === 0) return null;
  return { levels: levelled[0], levelled: levelled.length, shared: levelled.every((scale) => sameSteps(scale, levelled[0])) };
}

/** "Levels, lowest to highest: Beginner 1, Developing 2". When criteria use
 * different scales the words say so, because only the first is drawn. */
export function scaleText(scale: RubricScale): string {
  const list = scale.levels.map((step) => `${step.name} ${step.points}`).join(", ");
  return scale.shared ? `Levels, lowest to highest: ${list}` : `Levels of the first criterion, lowest to highest: ${list}. Other criteria use a different scale`;
}

export function criteriaSplit(criteria: readonly Pick<Criterion, "scope">[]): { paper: number; presentation: number } {
  const presentation = criteria.filter((criterion) => criterion.scope === "presentation").length;
  return { paper: criteria.length - presentation, presentation };
}

export function criteriaSplitParts(criteria: readonly Pick<Criterion, "scope">[]): SplitPart[] {
  const split = criteriaSplit(criteria);
  return [
    { label: "paper", value: split.paper, series: "a" },
    { label: "presentation", value: split.presentation, series: "c" },
  ];
}
