import { describe, expect, it } from "vitest";
import type { Criterion, RubricLevel } from "../api/types";
import { criteriaSplit, criteriaSplitParts, rubricScale, scaleText } from "./rubricScale";

function levels(...pairs: [string, number][]): RubricLevel[] {
  return pairs.map(([name, points], index) => ({ level: index + 1, name, descriptor: `${name} work`, points }));
}

function criterion(scope: "paper" | "presentation", scale: RubricLevel[] | null): Pick<Criterion, "levels" | "scope"> {
  return { scope, levels: scale };
}

describe("rubricScale", () => {
  it("is null when no paper criterion has levels", () => {
    expect(rubricScale([criterion("paper", null), criterion("presentation", levels(["Low", 1], ["High", 2]))])).toBeNull();
    expect(rubricScale([])).toBeNull();
  });

  it("takes the first levelled paper criterion, lowest level first", () => {
    const scale = rubricScale([
      criterion("paper", null),
      criterion("paper", levels(["Exemplary", 4], ["Beginning", 1], ["Proficient", 3], ["Developing", 2])),
    ]);
    expect(scale?.levels).toEqual([
      { name: "Beginning", points: 1 }, { name: "Developing", points: 2 }, { name: "Proficient", points: 3 }, { name: "Exemplary", points: 4 },
    ]);
    expect(scale?.levelled).toBe(1);
    expect(scale?.shared).toBe(true);
  });

  it("says when criteria use different scales, because only the first is drawn", () => {
    const scale = rubricScale([
      criterion("paper", levels(["Not met", 1], ["Met", 3])),
      criterion("paper", levels(["Beginner", 1], ["Exemplary", 4])),
    ]);
    expect(scale?.shared).toBe(false);
    expect(scaleText(scale!)).toBe("Levels of the first criterion, lowest to highest: Not met 1, Met 3. Other criteria use a different scale");
  });

  it("writes a shared scale as one plain list", () => {
    const shared = levels(["Low", 1], ["High", 2]);
    expect(scaleText(rubricScale([criterion("paper", shared), criterion("paper", shared)])!)).toBe("Levels, lowest to highest: Low 1, High 2");
  });
});

describe("criteria split", () => {
  it("counts paper and presentation criteria and draws them as two parts", () => {
    const criteria = [criterion("paper", null), criterion("paper", null), criterion("presentation", null)];
    expect(criteriaSplit(criteria)).toEqual({ paper: 2, presentation: 1 });
    expect(criteriaSplitParts(criteria)).toEqual([
      { label: "paper", value: 2, series: "a" },
      { label: "presentation", value: 1, series: "c" },
    ]);
  });
});
