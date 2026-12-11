import { describe, expect, it } from "vitest";
import { panelLevelsText } from "./PanelLevelsLine";

describe("panelLevelsText", () => {
  it("says nothing before a sheet has scored the criterion", () => {
    expect(panelLevelsText(undefined)).toBeNull();
    expect(panelLevelsText({ n_scored: 0, levels: [], agree: null })).toBeNull();
  });

  it("counts the sheets per level and says whether they agree", () => {
    expect(panelLevelsText({ n_scored: 3, levels: [{ level_name: "Proficient", count: 2 }, { level_name: "Developing", count: 1 }], agree: false }))
      .toBe("Panel: 2 Proficient, 1 Developing. The sheets differ.");
    expect(panelLevelsText({ n_scored: 2, levels: [{ level_name: "Proficient", count: 2 }], agree: true })).toBe("Panel: 2 Proficient. The sheets agree.");
    expect(panelLevelsText({ n_scored: 1, levels: [{ level_name: "Proficient", count: 1 }], agree: null })).toBe("Panel: 1 Proficient.");
  });
});
