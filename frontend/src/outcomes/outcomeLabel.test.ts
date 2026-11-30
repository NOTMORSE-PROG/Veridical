import { describe, expect, it } from "vitest";
import { outcomeOptionLabel, shownCodes, taggedCriteriaLabel } from "./outcomeLabel";

describe("outcome set card", () => {
  it("draws up to the limit of codes and counts the rest", () => {
    expect(shownCodes(["SO1", "SO2"], 8)).toEqual({ shown: ["SO1", "SO2"], more: 0 });
    expect(shownCodes(["a", "b", "c", "d"], 3)).toEqual({ shown: ["a", "b", "c"], more: 1 });
    expect(shownCodes([], 3)).toEqual({ shown: [], more: 0 });
  });

  it("words the tagged count for one and for several criteria", () => {
    expect(taggedCriteriaLabel(1)).toBe("Tagged in 1 criterion");
    expect(taggedCriteriaLabel(0)).toBe("Tagged in 0 criteria");
  });
});

describe("outcome option label", () => {
  it("names the set after the code so equal codes from two sets differ", () => {
    expect(outcomeOptionLabel("SO1", "BSIT Student Outcomes 2026")).toBe("SO1, BSIT Student Outcomes 2026");
    expect(outcomeOptionLabel("SO1", "BSCS outcomes")).not.toBe(outcomeOptionLabel("SO1", "BSIT Student Outcomes 2026"));
    expect(outcomeOptionLabel(" SO1 ", null)).toBe("SO1");
  });
});
