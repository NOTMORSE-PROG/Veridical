import { describe, expect, it } from "vitest";
import { isRubricEligibleForProgram, programsOverlap } from "./rubricEligibility";

describe("isRubricEligibleForProgram", () => {
  it("offers a rubric for every program to any manuscript", () => {
    expect(isRubricEligibleForProgram("CS", [])).toBe(true);
    expect(isRubricEligibleForProgram("CS", null)).toBe(true);
    expect(isRubricEligibleForProgram("CS", undefined)).toBe(true);
  });

  it("offers a rubric to a manuscript whose program is one of its programs", () => {
    expect(isRubricEligibleForProgram("CS", ["CS"])).toBe(true);
    expect(isRubricEligibleForProgram("IT", ["CS", "IT"])).toBe(true);
  });

  it("holds back a rubric whose programs do not include the manuscript's", () => {
    expect(isRubricEligibleForProgram("IT", ["CS"])).toBe(false);
    expect(isRubricEligibleForProgram("Other", ["CS", "IT"])).toBe(false);
  });

  it("offers every rubric to a manuscript with no program", () => {
    expect(isRubricEligibleForProgram(null, ["CS"])).toBe(true);
    expect(isRubricEligibleForProgram(undefined, ["CS", "IT"])).toBe(true);
    expect(isRubricEligibleForProgram("", ["CS"])).toBe(true);
  });
});

describe("programsOverlap", () => {
  it("never clashes when either side is for every program", () => {
    expect(programsOverlap([], [])).toBe(true);
    expect(programsOverlap([], ["CS"])).toBe(true);
    expect(programsOverlap(["CS"], undefined)).toBe(true);
  });

  it("clashes only when both name programs and share none", () => {
    expect(programsOverlap(["CS"], ["CS"])).toBe(true);
    expect(programsOverlap(["CS", "IT"], ["IT"])).toBe(true);
    expect(programsOverlap(["CS"], ["IT"])).toBe(false);
    expect(programsOverlap(["CS", "IT"], ["Other"])).toBe(false);
  });
});
