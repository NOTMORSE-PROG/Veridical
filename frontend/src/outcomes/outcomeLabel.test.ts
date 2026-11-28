import { describe, expect, it } from "vitest";
import { outcomeOptionLabel } from "./outcomeLabel";

describe("outcome option label", () => {
  it("names the set after the code so equal codes from two sets differ", () => {
    expect(outcomeOptionLabel("SO1", "BSIT Student Outcomes 2026")).toBe("SO1, BSIT Student Outcomes 2026");
    expect(outcomeOptionLabel("SO1", "BSCS outcomes")).not.toBe(outcomeOptionLabel("SO1", "BSIT Student Outcomes 2026"));
    expect(outcomeOptionLabel(" SO1 ", null)).toBe("SO1");
  });
});
