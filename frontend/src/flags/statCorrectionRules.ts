// The statistics correction form's rules, apart from its rendering so they
// can be tested on their own. The server checks everything again; these
// rules only stop a request that would certainly be refused.
import type { StatRecheckState, StatValueField, StatValuesOut } from "../api/types";

// A printed value's decimal places are their own value, named after it
// ("mean" and "mean_precision"). The instructor never types them: they are
// read from how many decimals the corrected number was typed with, because
// 0.050 and 0.05 are different printed values for the check.
const PRECISION_SUFFIX = "_precision";

export const STAT_CORRECTION_COPY = {
  section: "Check the values",
  intro: "The system read these numbers from the passage above. If it misread one, enter what the manuscript says and recheck. The arithmetic is recalculated; no AI is used.",
  open: "Correct the values read from the manuscript",
  value: "Value",
  read: "Read by the system",
  yours: "Your correction",
  emptyMeansKeep: "Leave a field empty to keep what the system read.",
  prefilled: "Fields are filled with your latest correction.",
  reset: "Reset",
  recheck: "Recheck with these values",
  needOne: "Enter at least one corrected value.",
  note: "Note (optional)",
  result: "Recheck result",
  resultColumn: "Result",
  close: "Close",
  failed: "The recheck could not be run. Your corrections are kept.",
  tryAgain: "Try again",
  conflictTitle: "This finding changed after you opened it",
  conflictBody: "Your corrections are kept. Reload the finding to see its current values, then recheck.",
  reload: "Reload the finding",
  unavailableTitle: "These values can no longer be corrected",
  decided: "The decision on this report is recorded, so values cannot be corrected. Reopen the decision to change anything.",
  waitingReport: "Loading the current assessment before values can be corrected.",
  latest: "Latest correction",
  enterNumber: "Enter a number.",
  enterWhole: "Enter a whole number.",
  enterWholeSample: "Enter a whole number for sample size.",
  pValueRange: "A p value is between 0 and 1.",
  percentRange: "Enter a percentage between 0 and 100.",
} as const;

export interface StatRow {
  field: StatValueField;
  // The field holding this value's printed decimal places, when it has one.
  precision?: StatValueField;
}

/** The rows a person sees: every value except the decimal-place counts. */
export function statRows(fields: readonly StatValueField[]): StatRow[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const paired = new Set<string>();
  const rows: StatRow[] = [];
  for (const field of fields) {
    if (field.key.endsWith(PRECISION_SUFFIX)) continue;
    const precision = byKey.get(`${field.key}${PRECISION_SUFFIX}`);
    if (precision) paired.add(precision.key);
    rows.push({ field, precision });
  }
  // A decimal-place count with no value beside it is shown as its own row.
  for (const field of fields) {
    if (field.key.endsWith(PRECISION_SUFFIX) && !paired.has(field.key)) rows.push({ field });
  }
  return rows;
}

const NUMBER_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export function decimalsTyped(text: string): number {
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
}

function formatNumber(value: number, places: number | undefined): string {
  if (places !== undefined && Number.isInteger(places) && places >= 0 && places <= 20) return value.toFixed(places);
  return String(value);
}

/** A value as it was printed, with its decimal places when they are known. */
export function displayValue(row: StatRow, values: Readonly<Record<string, number>>): string {
  const value = values[row.field.key];
  if (value === undefined) return "";
  return formatNumber(value, row.precision ? values[row.precision.key] : undefined);
}

export function originalValues(stat: StatValuesOut): Record<string, number> {
  return Object.fromEntries(stat.fields.map((field) => [field.key, field.value]));
}

/** The set the server holds now: the latest correction, else the original reading. */
export function valuesInForce(stat: StatValuesOut): Record<string, number> {
  const original = originalValues(stat);
  const latest = stat.latest_correction?.values;
  if (!latest) return original;
  return Object.fromEntries(stat.fields.map((field) => [field.key, latest[field.key] ?? original[field.key]]));
}

/** What each input starts with: the latest correction where it differs from the reading. */
export function initialDrafts(stat: StatValuesOut): Record<string, string> {
  const original = originalValues(stat);
  const current = valuesInForce(stat);
  const drafts: Record<string, string> = {};
  for (const row of statRows(stat.fields)) {
    const changed = current[row.field.key] !== original[row.field.key]
      || (row.precision !== undefined && current[row.precision.key] !== original[row.precision.key]);
    drafts[row.field.key] = changed ? displayValue(row, current) : "";
  }
  return drafts;
}

function rangeMessage(field: StatValueField): string {
  if (field.key === "p_value") return STAT_CORRECTION_COPY.pValueRange;
  if (field.key.startsWith("part_")) return STAT_CORRECTION_COPY.percentRange;
  const min = formatNumber(field.minimum, undefined);
  const max = formatNumber(field.maximum, undefined);
  return field.exclusive_minimum ? `Enter a value greater than ${min}, up to ${max}.` : `Enter a value from ${min} to ${max}.`;
}

/** The problem with one typed value, or null. Empty means "keep the reading". */
export function fieldError(row: StatRow, text: string): string | null {
  const typed = text.trim();
  if (typed === "") return null;
  if (!NUMBER_TEXT.test(typed)) return STAT_CORRECTION_COPY.enterNumber;
  const value = Number(typed);
  if (!Number.isFinite(value)) return STAT_CORRECTION_COPY.enterNumber;
  const { field } = row;
  if (field.value_type === "integer" && !Number.isInteger(value)) {
    return field.key === "n" ? STAT_CORRECTION_COPY.enterWholeSample : STAT_CORRECTION_COPY.enterWhole;
  }
  const below = field.exclusive_minimum ? value <= field.minimum : value < field.minimum;
  if (below || value > field.maximum) return rangeMessage(field);
  if (row.precision && decimalsTyped(typed) > row.precision.maximum) {
    return `Enter at most ${row.precision.maximum} decimal places.`;
  }
  return null;
}

/**
 * Every value of the finding, as the API requires: a typed value replaces the
 * reading, an empty field keeps it, and each decimal-place count comes from
 * how the value beside it was typed.
 */
export function correctedValues(stat: StatValuesOut, drafts: Readonly<Record<string, string>>): Record<string, number> {
  const values = originalValues(stat);
  for (const row of statRows(stat.fields)) {
    const typed = (drafts[row.field.key] ?? "").trim();
    if (typed === "") continue;
    values[row.field.key] = Number(typed);
    if (row.precision) values[row.precision.key] = decimalsTyped(typed);
  }
  return values;
}

export function sameValues(left: Readonly<Record<string, number>>, right: Readonly<Record<string, number>>): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => left[key] === right[key]);
}

/** The row a server refusal belongs to: a decimal-place error shows on its value. */
export function rowKeyFor(fieldKey: string): string {
  return fieldKey.endsWith(PRECISION_SUFFIX) ? fieldKey.slice(0, -PRECISION_SUFFIX.length) : fieldKey;
}

export const RECHECK_OUTCOME: Record<StatRecheckState, { chip: string; tone: "neutral" | "warning"; icon?: "check"; sentence: string }> = {
  consistent: { chip: "Consistent", tone: "neutral", icon: "check", sentence: "The corrected values agree with each other." },
  still_inconsistent: {
    chip: "Still a possible inconsistency",
    tone: "warning",
    sentence: "With the corrected values the numbers still do not agree. This may be a rounding difference or a typing slip in the manuscript.",
  },
  not_rechecked: { chip: "Could not recheck", tone: "neutral", sentence: "These values are not enough to recalculate." },
  original_restored: {
    chip: "Back to the original reading",
    tone: "neutral",
    sentence: "The values match what the system first read, so the original finding applies again.",
  },
};

/** Where the finding stands after a recheck, in plain words. */
export function findingStateAfter(result: { state: StatRecheckState; set_aside?: boolean; reopened?: boolean }, confirmed: boolean): string {
  if (result.set_aside) return "The finding was set aside because the corrected values agree. The readiness band was recalculated.";
  if (result.reopened) return "The finding is open again. An earlier correction had set it aside.";
  if (result.state === "consistent" && confirmed) {
    return "You confirmed this finding earlier, so it stays confirmed. Decide whether it still holds.";
  }
  if (result.state === "original_restored") return "The finding stands as first recorded.";
  if (result.state === "consistent") return "The finding was not changed.";
  return "The finding stays open. Its usual actions are below.";
}
