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

/** A rating or pass mark, as the rubric's own percentage, one decimal at most. */
export function formatPercent(value: number): string {
  return `${Number.isInteger(value) ? value : Math.round(value * 10) / 10}%`;
}

export function passMarkLabel(rubric: Pick<Rubric, "pass_mark" | "effective_pass_mark">): string {
  const effective = rubric.effective_pass_mark;
  if (effective === undefined) return "Pass mark not recorded";
  const value = formatPoints(effective);
  return rubric.pass_mark === null || rubric.pass_mark === undefined ? `Pass mark ${value} (default)` : `Pass mark ${value}`;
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
