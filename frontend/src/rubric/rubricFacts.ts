// V-108: how a rubric's kind, pass mark, criteria and points are written on
// every screen, so the library, the picker and the report say them the same
// way. A rubric's points are its own printed scale (D-038), never the
// readiness band.
import type { Criterion, Rubric, RubricKind } from "../api/types";

export const KIND_LABEL: Record<RubricKind, string> = {
  general: "General",
  student_outcome: "Student outcome",
};

export function kindLabel(kind: RubricKind | undefined): string {
  return KIND_LABEL[kind ?? "general"];
}

/** Points can carry decimals from the rubric's own scale; show at most two. */
export function formatPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}

/** A rating or pass mark on the rubric's scale of 100 (V-108: one unit, and
 * never a percent sign, wherever the instructor reads it). */
export function outOf100(value: number): string {
  return `${Number.isInteger(value) ? value : Math.round(value * 10) / 10} out of 100`;
}

/** A share of possible points as a whole number on the scale of 100
 * ("43 out of 100", never 42.9). For the Student Outcome roll-up, which
 * carries no pass mark that a rounded figure could seem to contradict. */
export function wholeOutOf100(value: number): string {
  return `${Math.round(value)} out of 100`;
}

/** Points possible on the paper criteria that carry levels, as the report
 * counts them; presentation criteria are scored apart. */
export function paperPointsPossible(criteria: readonly Criterion[]): number {
  return criteria
    .filter((criterion) => criterion.scope !== "presentation" && (criterion.levels?.length ?? 0) > 0)
    .reduce((total, criterion) => total + Math.max(...(criterion.levels ?? []).map((level) => level.points)), 0);
}

/** "Pass mark: 75 out of 100 (12 of 16 points)": the points part only when
 * the rubric's own points are known. */
export function passMarkText(passMark: number, possible: number | null | undefined): string {
  const points = possible && possible > 0
    ? ` (${formatPoints(Math.round(possible * passMark) / 100)} of ${formatPoints(possible)} points)` : "";
  return `Pass mark: ${outOf100(passMark)}${points}`;
}

export function passMarkLabel(rubric: Pick<Rubric, "pass_mark" | "effective_pass_mark" | "criteria">): string {
  const effective = rubric.effective_pass_mark;
  if (effective === undefined) return "Pass mark not recorded";
  const text = passMarkText(effective, paperPointsPossible(rubric.criteria ?? []));
  return rubric.pass_mark === null || rubric.pass_mark === undefined ? `${text}, the default` : text;
}

/** The pass mark as a short fact for a list card: "Pass mark 80". The
 * points and the word "default" belong to the opened rubric. */
export function passMarkShort(rubric: Pick<Rubric, "effective_pass_mark">): string {
  const effective = rubric.effective_pass_mark;
  return effective === undefined ? "Pass mark not recorded" : `Pass mark ${Number.isInteger(effective) ? effective : Math.round(effective * 10) / 10}`;
}

/** "9 criteria" or "1 criterion". */
export function criteriaCountText(count: number): string {
  return `${count} ${count === 1 ? "criterion" : "criteria"}`;
}

export function criteriaBreakdown(criteria: readonly Criterion[]): string {
  const presentation = criteria.filter((criterion) => criterion.scope === "presentation").length;
  const paper = criteria.length - presentation;
  const noun = criteria.length === 1 ? "criterion" : "criteria";
  return `${criteria.length} ${noun}: ${paper} paper, ${presentation} presentation`;
}

export function taggedCount(criteria: readonly Criterion[]): number {
  return criteria.filter((criterion) => (criterion.student_outcomes ?? []).length > 0).length;
}

/** A rubric read that carries its criteria. Anything else is treated as not
 * loaded, so a partial answer never shows invented counts. */
export function isRubricDetail(value: unknown): value is Rubric {
  return Boolean(value && typeof value === "object" && Array.isArray((value as Rubric).criteria));
}

/** Every rubric a check applied, in order, as one phrase: "Capstone Format"
 * for one, "2 rubrics: Capstone Format; SO Research" for several. */
export function appliedRubricsText(titles: readonly string[], fallback: string): string {
  const named = titles.filter((title) => title.trim());
  if (named.length <= 1) return named[0] ?? fallback;
  return `${named.length} rubrics: ${named.join("; ")}`;
}

/** Criterion id to its rubric's name, only when a check applied several
 * rubrics, so two criteria with the same text can be told apart. */
export function rubricNameByCriterion(sections: readonly { title: string; criteria: readonly { criterion_id: number }[] }[] | undefined): ReadonlyMap<number, string> {
  if (!sections || sections.length < 2) return new Map();
  return new Map(sections.flatMap((section) => section.criteria.map((row) => [row.criterion_id, section.title] as const)));
}

/** Why a typed pass mark cannot be saved, or undefined when it can (empty
 * means the default). The server refuses the same values. */
const PASS_MARK_PATTERN = /^\d{1,3}(?:\.\d{1,2})?$/;

export function passMarkError(raw: string): string | undefined {
  if (raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!PASS_MARK_PATTERN.test(raw.trim()) || !Number.isFinite(value) || value < 1 || value > 100) {
    return "Enter a pass mark from 1 to 100, with at most two decimals.";
  }
  return undefined;
}
