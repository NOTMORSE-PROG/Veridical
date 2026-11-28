// V-108 (screen 4d): the rules for a scale written by hand, the same ones the
// server applies on save (backend `hand_scale_problem`), so the screen can
// say what is wrong before anything is sent.
import type { Criterion, RubricLevel } from "../api/types";
import { RUBRIC_LEVEL_LIMITS } from "../config/ui";

/** Levels as numbered in the order shown, lowest first. Structure changes
 * (adding, removing, reordering) make the scale the instructor's own. */
export function renumber(levels: readonly RubricLevel[], owned: boolean): RubricLevel[] {
  return levels.map((level, index) => {
    const next: RubricLevel = { ...level, level: index + 1 };
    if (owned) {
      next.origin = "instructor";
      delete next.source;
    }
    return next;
  });
}

export function levelProblems(levels: readonly RubricLevel[] | null): string[] {
  if (!levels || levels.length === 0) return [];
  const problems: string[] = [];
  if (levels.length < RUBRIC_LEVEL_LIMITS.minCount) {
    problems.push("A scale needs at least two levels. Remove the last level to have no scale.");
  }
  if (levels.length > RUBRIC_LEVEL_LIMITS.maxCount) {
    problems.push(`A criterion can have at most ${RUBRIC_LEVEL_LIMITS.maxCount} levels.`);
  }
  if (levels.some((level) => !level.name.trim())) problems.push("Every level needs a name.");
  if (levels.some((level) => !level.descriptor.trim())) problems.push("Every level needs a description.");
  if (levels.some((level) => !Number.isFinite(level.points) || level.points < 0 || level.points > RUBRIC_LEVEL_LIMITS.maxPoints)) {
    problems.push(`Points must be a number from 0 to ${RUBRIC_LEVEL_LIMITS.maxPoints}.`);
  } else if (levels.every((level) => level.points <= 0)) {
    problems.push("At least one level must be worth more than 0 points.");
  }
  const owned = levels.some((level) => level.origin === "instructor");
  if (owned) {
    const names = levels.map((level) => level.name.trim().toLocaleLowerCase());
    if (new Set(names).size !== names.length) problems.push("Each level needs its own name.");
    if (levels.some((level) => level.name.length > RUBRIC_LEVEL_LIMITS.nameMaxChars)) {
      problems.push(`A level name can be at most ${RUBRIC_LEVEL_LIMITS.nameMaxChars} characters.`);
    }
    if (levels.some((level) => level.descriptor.length > RUBRIC_LEVEL_LIMITS.descriptorMaxChars)) {
      problems.push(`A level description can be at most ${RUBRIC_LEVEL_LIMITS.descriptorMaxChars} characters.`);
    }
  }
  return problems;
}

/** Whether any paper criterion has a scale, which is what gives the rubric
 * points, a pass mark and something for panel members to score. */
export function hasLevelledPaperCriterion(criteria: readonly Pick<Criterion, "levels" | "scope">[]): boolean {
  return criteria.some((criterion) => criterion.scope !== "presentation" && (criterion.levels?.length ?? 0) >= RUBRIC_LEVEL_LIMITS.minCount);
}
