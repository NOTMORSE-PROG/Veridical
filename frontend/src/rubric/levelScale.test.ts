import { describe, expect, it } from "vitest";
import { readWrittenScale } from "./levelScale";

const summary = (text: string) => readWrittenScale(text)?.levels.map((level) => [level.name, level.points, level.descriptor]);

describe("readWrittenScale", () => {
  it("reads named levels with points in parentheses and their descriptions", () => {
    const text = "States the objectives of the study. Beginner (1): No objectives are stated. "
      + "Developing (2): Objectives are vague. Proficient (3): Objectives are clear. "
      + "Exemplary (4): Objectives are clear, specific and measurable.";
    expect(summary(text)).toEqual([
      ["Beginner", 1, "No objectives are stated."],
      ["Developing", 2, "Objectives are vague."],
      ["Proficient", 3, "Objectives are clear."],
      ["Exemplary", 4, "Objectives are clear, specific and measurable."],
    ]);
    expect(readWrittenScale(text)?.patternId).toBe("name_points_in_parentheses");
  });

  it("reads two-word names and points written with a unit, and lists the lowest first", () => {
    const text = "Excellent (10 pts) complete and correct; Very Good (8 pts) minor gaps; Needs Work (5 points) several gaps";
    expect(summary(text)).toEqual([
      ["Needs Work", 5, "several gaps"],
      ["Very Good", 8, "minor gaps"],
      ["Excellent", 10, "complete and correct"],
    ]);
  });

  it("reads names followed by points after a colon or an equals sign", () => {
    const text = "Outstanding: 5 points, all requirements met. Satisfactory = 3 pts, most met. Poor: 1 point, few met.";
    expect(summary(text)?.map(([name, points]) => [name, points])).toEqual([["Poor", 1], ["Satisfactory", 3], ["Outstanding", 5]]);
  });

  it("reads a numbered scale 1 to N with names, leaving descriptions to fill in", () => {
    expect(summary("Rate the layout: 1 = Poor, 2 = Fair, 3 = Good, 4 = Excellent.")).toEqual([
      ["Poor", 1, ""],
      ["Fair", 2, ""],
      ["Good", 3, ""],
      ["Excellent", 4, ""],
    ]);
    expect(summary("1) Missing 2) Partial 3) Complete")?.map(([name]) => name)).toEqual(["Missing", "Partial", "Complete"]);
  });

  it("marks every proposed level as the instructor's own scale", () => {
    const levels = readWrittenScale("Low (1) weak. High (2) strong.")!.levels;
    expect(levels.every((level) => level.origin === "instructor" && level.source === undefined)).toBe(true);
    expect(levels.map((level) => level.level)).toEqual([1, 2]);
  });

  it.each([
    ["a citation year", "The review cites Santos (2019) and Reyes (2021) among recent studies."],
    ["chapter numbers", "Chapter 1 (Introduction) and Chapter 2 (Review of Related Literature) are complete."],
    ["a numbered list of steps", "Step 1: Collect the data. Step 2: Analyze the data."],
    ["figure and page references", "See Figure (1) on Page (4) for the context diagram."],
    ["formatting rules", "Uses 12 point font with 1.5 spacing (Times New Roman), APA (7) edition."],
    ["a single rated level", "Exemplary (4): the work is complete."],
    ["repeated points", "Good (3) solid. Very Good (3) solid too."],
    ["a numbered list with a gap", "1 = Poor, 3 = Good, 4 = Excellent"],
    ["all levels worth nothing", "None (0) nothing. Zero (0) nothing either."],
    ["plain prose", "The manuscript discusses the methodology in detail and cites relevant literature."],
  ])("does not read %s as a scale", (_, text) => {
    expect(readWrittenScale(text)).toBeNull();
  });
});
