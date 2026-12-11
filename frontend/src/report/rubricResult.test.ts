import { describe, expect, it } from "vitest";
import type { RubricSection } from "../api/types";
import { panelSheetsText, rubricResult } from "./rubricResult";

const SECTION = {
  achieved_points: 6, max_points: 10, rating_basis: "automatic", provisional_meets_pass_mark: true, meets_pass_mark: null,
  n_levelled: 3, n_decided: 0, panel_assigned: 3, panel_sheets: 0,
} as unknown as RubricSection;

describe("rubricResult with the panel's points", () => {
  it.each([
    ["met", "Met"],
    ["below", "Below the pass mark"],
    ["waiting", "Waiting for the panel"],
  ] as const)("reads %s from panel_state, not from the system's points", (state, short) => {
    expect(rubricResult({ ...SECTION, panel_state: state, panel_max_points: 10 }).short).toBe(short);
  });

  it("says 'from N sheets' only once a sheet is in", () => {
    expect(panelSheetsText({ panel_sheets: 0, panel_assigned: 3 })).toBeNull();
    expect(panelSheetsText({ panel_sheets: 1, panel_assigned: 3 })).toBe("from 1 sheet");
    expect(panelSheetsText({ panel_sheets: 3, panel_assigned: 3 })).toBe("from 3 sheets");
  });

  it("shows the system's points only as a labelled suggestion when no panel reading exists", () => {
    expect(rubricResult(SECTION).short).toBe("Suggested: would meet");
    expect(rubricResult({ ...SECTION, provisional_meets_pass_mark: false }).short).toBe("Suggested: would be below");
  });

  it("keeps a result saved before the panel took over", () => {
    expect(rubricResult({ ...SECTION, rating_basis: "recorded", meets_pass_mark: true }).short).toBe("Met");
    expect(rubricResult({ ...SECTION, achieved_points: null, max_points: null }).short).toBe("No points scale");
  });
});
