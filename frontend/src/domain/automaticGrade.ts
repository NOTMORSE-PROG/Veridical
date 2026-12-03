// F3/F8 screen 4h: how an automatic grade was chosen, shown beside the grade
// until an instructor changes it (owner decision 2026-10-29).
import type { CriterionResultOut } from "../api/types";

export const AUTOMATIC_GRADE_COPY = {
  agreed: "Graded automatically: the AI chose this grade in {agreeing} of {passes} grading passes. Matching passes show consistency, not confirmation.",
  middle_of_three: "Graded automatically: the three grading passes disagreed, so the middle grade of the three was used.",
  lower_of_two: "Graded automatically: two grading passes disagreed and no third pass settled it with quotes found in the manuscript, so the lower of the two grades was used.",
  single_verified_pass: "Graded automatically: only one grading pass gave a grade with quotes found in the manuscript, so its grade was used. The other pass's grade had no quotes found in the manuscript, so it was not used.",
  caution: "The quote check did not support this grade: {reason}",
  scope_caution: "{reason}",
  incomplete_caution: "The quote check did not give a usable answer for this criterion, so it neither confirms nor questions this grade.",
  chip_caution: "evidence not confirmed",
  chip_scope_caution: "quotes cannot confirm",
  allRecorded: "Every criterion has a recorded outcome. Automatic grades are listed in the Grades tab, where Change grade sets a different level. Continue to the Findings tab.",
  confirmUnchanged: "Recording this decision also confirms the {count} automatic grade(s) you did not change.",
  change: "Change grade",
  changeAgain: "Change grade again",
} as const;

type AutomaticGradeRow = Pick<CriterionResultOut, "decision_basis" | "support_caution" | "support_caution_scope" | "support_check_incomplete" | "later_note" | "agreeing_passes" | "grading_passes">;

const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_match, key: string) => String(values[key]));

// What each grading pass chose, so a disagreement behind the grade is visible.
// Kept apart from AUTOMATIC_GRADE_COPY, which the PDF export mirrors word for word.
export const GRADE_PASSES_COPY = {
  passes: "What each grading pass chose: {passes}. Each pass is a separate run of the same AI, not an independent reviewer.",
  pass: "Pass {n} {grade}",
  noGrade: "no grade recorded",
} as const;

// A pass/fail criterion's votes in the card's own words; a level name is shown
// as recorded. "uncertain" is an abstention, the same as no grade.
const VOTE_WORDS: Record<string, string> = { pass: "Meets criterion", partial: "Partly meets criterion", fail: "Does not meet" };

/** The button that accepts the automatic grade, in plain words: the level's
 * name for a levelled criterion, "Meets criterion" and the like otherwise,
 * never a bare "pass" or "fail". */
export function acceptSuggestionLabel(verdict: string, levelled: boolean): string {
  if (levelled) return `Accept the suggested level: ${verdict}`;
  return `Accept the suggestion: ${VOTE_WORDS[verdict.trim().toLowerCase()] ?? verdict}`;
}

function voteWords(vote: string | null): string | null {
  const value = vote?.trim();
  if (!value || value.toLowerCase() === "uncertain") return null;
  return VOTE_WORDS[value.toLowerCase()] ?? value;
}

// What each grading pass chose, shown only when the passes were not all the
// same grade (a disagreement, or a pass that gave none): a unanimous grade
// already says so in how it was chosen. Worded neutrally, because a pass with
// no grade abstained rather than disagreed.
export function automaticGradePasses(row: Pick<CriterionResultOut, "votes">): string | null {
  const votes = Array.isArray(row.votes) ? row.votes.filter((vote) => vote === null || typeof vote === "string").map(voteWords) : [];
  if (votes.length < 2 || votes.every((vote) => vote === votes[0])) return null;
  return fill(GRADE_PASSES_COPY.passes, {
    passes: votes.map((vote, index) => fill(GRADE_PASSES_COPY.pass, { n: index + 1, grade: vote ?? GRADE_PASSES_COPY.noGrade })).join(", "),
  });
}

// How the automatic grade was chosen. Empty when the AI did not grade.
export function automaticGradeLines(row: AutomaticGradeRow): string[] {
  if (row.decision_basis) return [AUTOMATIC_GRADE_COPY[row.decision_basis]];
  if (row.grading_passes && row.agreeing_passes) {
    return [fill(AUTOMATIC_GRADE_COPY.agreed, { agreeing: row.agreeing_passes, passes: row.grading_passes })];
  }
  return [];
}

// Cautions written before grades were kept could end "no automatic grade was
// assigned". The grade beside them was kept, so that sentence is left out.
const STALE_NO_GRADE = /[\s;,.]*no automatic grade was assigned\.?\s*$/i;

// The specific caution on an automatic grade, shown apart from how it was chosen.
export function automaticGradeCaution(row: AutomaticGradeRow): string | null {
  if (automaticGradeLines(row).length === 0) return null;
  const reason = row.support_caution?.replace(STALE_NO_GRADE, "").trim();
  // A note added after the check (BUG-611) stands in the same place, already
  // worded to say it came later.
  if (!reason) return row.later_note || null;
  // A level quoted passages cannot show at all: the caution says what the
  // grade is about, not that a check failed. A quote check that gave no
  // usable answer says it did not finish, not that it rejected the grade.
  const template = row.support_caution_scope
    ? AUTOMATIC_GRADE_COPY.scope_caution
    : row.support_check_incomplete
      ? AUTOMATIC_GRADE_COPY.incomplete_caution
      : AUTOMATIC_GRADE_COPY.caution;
  return fill(template, { reason: /[.!?]$/.test(reason) ? reason : `${reason}.` });
}

// The short label beside the grade, in the same terms as the caution below it.
export function automaticGradeChip(row: AutomaticGradeRow): string | null {
  if (!automaticGradeCaution(row)) return null;
  const scope = row.support_caution_scope || (!row.support_caution && Boolean(row.later_note));
  return scope ? AUTOMATIC_GRADE_COPY.chip_scope_caution : AUTOMATIC_GRADE_COPY.chip_caution;
}

export function fillAutomaticConfirmation(count: number): string {
  return fill(AUTOMATIC_GRADE_COPY.confirmUnchanged, { count });
}
