import { describe, expect, it } from "vitest";
import type { StatValueField, StatValuesOut } from "../api/types";
import {
  correctedValues,
  decimalsTyped,
  displayValue,
  fieldError,
  findingStateAfter,
  initialDrafts,
  rowKeyFor,
  sameValues,
  statRows,
  valuesInForce,
} from "./statCorrectionRules";

function field(key: string, label: string, value: number, extra: Partial<StatValueField> = {}): StatValueField {
  return { key, label, value, value_type: "number", minimum: -1e9, maximum: 1e9, ...extra };
}

const GRIMMER: StatValuesOut = {
  kind: "grimmer_inconsistent",
  correction_count: 0,
  latest_correction: null,
  fields: [
    field("n", "Sample size (n)", 28, { value_type: "integer", minimum: 1, maximum: 1e9 }),
    field("mean", "Mean", 3.4),
    field("mean_precision", "Decimal places printed for the mean", 2, { value_type: "integer", minimum: 0, maximum: 6 }),
    field("sd", "Standard deviation (SD)", 0.61, { minimum: 0 }),
    field("sd_precision", "Decimal places printed for the standard deviation", 2, { value_type: "integer", minimum: 0, maximum: 6 }),
  ],
};

describe("statistics correction rules", () => {
  it("hides decimal-place counts behind the value they belong to", () => {
    const rows = statRows(GRIMMER.fields);
    expect(rows.map((row) => row.field.key)).toEqual(["n", "mean", "sd"]);
    expect(rows[1].precision?.key).toBe("mean_precision");
    expect(rows[0].precision).toBeUndefined();
  });

  it("prints a value with the decimal places the manuscript printed", () => {
    const [, mean] = statRows(GRIMMER.fields);
    expect(displayValue(mean, { mean: 3.4, mean_precision: 2 })).toBe("3.40");
  });

  it("counts typed decimal places, trailing zeros included", () => {
    expect(decimalsTyped("0.050")).toBe(3);
    expect(decimalsTyped("82")).toBe(0);
    expect(decimalsTyped(".5")).toBe(1);
  });

  it("sends every value, keeping the reading for empty fields and deriving decimal places", () => {
    expect(correctedValues(GRIMMER, { n: "82", mean: "3.470", sd: "" })).toEqual({
      n: 82, mean: 3.47, mean_precision: 3, sd: 0.61, sd_precision: 2,
    });
  });

  it("judges each typed value against its own bounds and type", () => {
    const [n, mean, sd] = statRows(GRIMMER.fields);
    expect(fieldError(n, "")).toBeNull();
    expect(fieldError(n, "abc")).toBe("Enter a number.");
    expect(fieldError(n, "28.5")).toBe("Enter a whole number for sample size.");
    expect(fieldError(n, "0")).toBe("Enter a value from 1 to 1000000000.");
    expect(fieldError(sd, "-1")).toBe("Enter a value from 0 to 1000000000.");
    expect(fieldError(mean, "3.1234567")).toBe("Enter at most 6 decimal places.");
    expect(fieldError(mean, "1e3")).toBe("Enter a number.");
  });

  it("uses the plain p value and percentage wording", () => {
    const rows = statRows([
      field("p_value", "Reported p-value", 0.05, { minimum: 0, maximum: 1 }),
      field("part_1", "Percentage for Yes", 40, { minimum: 0, maximum: 100 }),
      field("df1", "Degrees of freedom (first)", 27, { minimum: 0, exclusive_minimum: true }),
    ]);
    expect(fieldError(rows[0], "1.2")).toBe("A p value is between 0 and 1.");
    expect(fieldError(rows[1], "120")).toBe("Enter a percentage between 0 and 100.");
    expect(fieldError(rows[2], "0")).toBe("Enter a value greater than 0, up to 1000000000.");
  });

  it("starts from the latest correction and compares against the set in force", () => {
    const corrected: StatValuesOut = {
      ...GRIMMER,
      correction_count: 1,
      latest_correction: {
        id: 3,
        values: { n: 82, mean: 3.4, mean_precision: 2, sd: 0.61, sd_precision: 2 },
        result: { state: "consistent", kind: null, summary: "", arithmetic: {} },
        note: null,
        created_at: "2026-11-28T01:00:00Z",
      },
    };
    expect(initialDrafts(corrected)).toEqual({ n: "82", mean: "", sd: "" });
    expect(sameValues(correctedValues(corrected, initialDrafts(corrected)), valuesInForce(corrected))).toBe(true);
    expect(sameValues(correctedValues(corrected, { n: "", mean: "", sd: "" }), valuesInForce(corrected))).toBe(false);
  });

  it("puts a decimal-place refusal on the value it belongs to", () => {
    expect(rowKeyFor("mean_precision")).toBe("mean");
    expect(rowKeyFor("n")).toBe("n");
  });

  it("states where the finding stands without accusing anyone", () => {
    expect(findingStateAfter({ state: "consistent", set_aside: true }, false)).toMatch(/set aside/);
    expect(findingStateAfter({ state: "consistent" }, true)).toMatch(/stays confirmed/);
    expect(findingStateAfter({ state: "still_inconsistent" }, false)).toMatch(/stays open/);
    expect(findingStateAfter({ state: "still_inconsistent", reopened: true }, false)).toMatch(/open again/);
    for (const text of [findingStateAfter({ state: "not_rechecked" }, false), findingStateAfter({ state: "original_restored" }, false)]) {
      expect(text).not.toMatch(/error|wrong|false|fabricat/i);
    }
  });
});
