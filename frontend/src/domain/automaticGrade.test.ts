import { describe, expect, it } from "vitest";
import { AUTOMATIC_GRADE_COPY, automaticGradeCaution, automaticGradeChip, automaticGradeLines, automaticGradePasses } from "./automaticGrade";

describe("automaticGradeLines", () => {
  it("states how many grading passes chose the grade", () => {
    expect(automaticGradeLines({ agreeing_passes: 2, grading_passes: 3 })).toEqual([
      "Graded automatically: the AI chose this grade in 2 of 3 grading passes. Matching passes show consistency, not confirmation.",
    ]);
  });

  it("names the rule used when the passes did not simply agree, and keeps the caution apart", () => {
    const row = { decision_basis: "middle_of_three" as const, agreeing_passes: 1, grading_passes: 3,
      support_caution: "The quote shows the topic but not the preview." };
    expect(automaticGradeLines(row)).toEqual([AUTOMATIC_GRADE_COPY.middle_of_three]);
    expect(automaticGradeCaution(row)).toBe("The quote check did not support this grade: The quote shows the topic but not the preview.");
  });

  it("never says no grade was assigned beside a grade that was kept", () => {
    expect(automaticGradeCaution({ agreeing_passes: 2, grading_passes: 2,
      support_caution: "Review the criterion and its performance level directly; no automatic grade was assigned." }))
      .toBe("The quote check did not support this grade: Review the criterion and its performance level directly.");
  });

  it("does not call a whole-paper grade's caution a failed evidence check", () => {
    const caution = "This grade is about the whole paper, such as its tone, which a few quoted passages cannot show.";
    expect(automaticGradeCaution({ agreeing_passes: 2, grading_passes: 2, support_caution: caution, support_caution_scope: true }))
      .toBe(caution);
    expect(automaticGradeCaution({ agreeing_passes: 2, grading_passes: 2, support_caution: caution }))
      .toBe(`The quote check did not support this grade: ${caution}`);
  });

  it("says a quote check that did not finish neither confirms nor questions the grade", () => {
    const stored = "The evidence-support response was missing, ambiguous or incomplete.";
    const unfinished = { agreeing_passes: 2, grading_passes: 2, support_caution: stored, support_check_incomplete: true };
    expect(automaticGradeCaution(unfinished))
      .toBe("The quote check did not give a usable answer for this criterion, so it neither confirms nor questions this grade.");
    expect(automaticGradeCaution(unfinished)).not.toContain("did not support");
    expect(automaticGradeChip(unfinished)).toBe(AUTOMATIC_GRADE_COPY.chip_caution);
    // A real "not supported" answer keeps its own wording and reason.
    const rejected = { agreeing_passes: 2, grading_passes: 2, support_caution: "The quote shows the topic only.", support_check_incomplete: false };
    expect(automaticGradeCaution(rejected)).toBe("The quote check did not support this grade: The quote shows the topic only.");
    // A level quotes cannot show keeps the scope wording even if the check also did not finish.
    const scope = "This grade is about the whole paper, such as its tone, which a few quoted passages cannot show.";
    expect(automaticGradeCaution({ ...unfinished, support_caution: scope, support_caution_scope: true })).toBe(scope);
  });

  it("labels the grade the same way as its caution", () => {
    const base = { agreeing_passes: 2, grading_passes: 2, support_caution: "Quotes cannot confirm this grade." };
    expect(automaticGradeChip({ ...base, support_caution_scope: true })).toBe(AUTOMATIC_GRADE_COPY.chip_scope_caution);
    expect(automaticGradeChip(base)).toBe(AUTOMATIC_GRADE_COPY.chip_caution);
    expect(automaticGradeChip({ agreeing_passes: 2, grading_passes: 2 })).toBeNull();
  });

  it("shows a note added after the check where a caution would be, saying it came later", () => {
    const later_note = "Added after this check: quotes cannot confirm this grade.";
    const row = { agreeing_passes: 2, grading_passes: 2, later_note };
    expect(automaticGradeCaution(row)).toBe(later_note);
    expect(automaticGradeChip(row)).toBe(AUTOMATIC_GRADE_COPY.chip_scope_caution);
    // A caution saved with the check comes first.
    expect(automaticGradeCaution({ ...row, support_caution: "The quote shows the topic only." }))
      .toBe("The quote check did not support this grade: The quote shows the topic only.");
    // Nothing for a grade the AI did not choose.
    expect(automaticGradeCaution({ later_note })).toBeNull();
  });

  it("says nothing for rows the AI did not grade", () => {
    expect(automaticGradeLines({})).toEqual([]);
    expect(automaticGradeLines({ support_caution: "orphaned caution" })).toEqual([]);
    expect(automaticGradeCaution({ support_caution: "orphaned caution" })).toBeNull();
  });

  it("names each pass's grade in the card's words, only when the passes were not all the same", () => {
    expect(automaticGradePasses({ votes: ["Proficient", "Proficient", "Beginner"] }))
      .toBe("What each grading pass chose: Pass 1 Proficient, Pass 2 Proficient, Pass 3 Beginner. Each pass is a separate run of the same AI, not an independent reviewer.");
    expect(automaticGradePasses({ votes: ["pass", "fail", "pass"] })).toContain("Pass 1 Meets criterion, Pass 2 Does not meet, Pass 3 Meets criterion.");
    // An abstaining "uncertain" pass reads the same as a pass with no grade.
    expect(automaticGradePasses({ votes: ["Exemplary", null, "uncertain"] })).toContain("Pass 2 no grade recorded, Pass 3 no grade recorded.");
    expect(automaticGradePasses({ votes: ["Proficient", "Proficient"] })).toBeNull();
    expect(automaticGradePasses({ votes: [] })).toBeNull();
    expect(automaticGradePasses({})).toBeNull();
  });
});

describe("accepting the automatic grade (V-108)", () => {
  it("names the level for a levelled criterion and never says a bare pass or fail", async () => {
    const { acceptSuggestionLabel } = await import("./automaticGrade");
    expect(acceptSuggestionLabel("Proficient", true)).toBe("Accept the suggested level: Proficient");
    expect(acceptSuggestionLabel("fail", false)).toBe("Accept the suggestion: Does not meet");
    expect(acceptSuggestionLabel("pass", false)).toBe("Accept the suggestion: Meets criterion");
    expect(acceptSuggestionLabel("partial", false)).toBe("Accept the suggestion: Partly meets criterion");
  });
});
