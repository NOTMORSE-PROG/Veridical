import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime, localDate } from "./localDate";

const VALUE = "2026-11-27T01:10:20Z";

describe("shared date formatting", () => {
  it("prints a date one way, whatever the caller", () => {
    const expected = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(VALUE));
    expect(formatDate(VALUE)).toBe(expected);
    expect(formatDate(new Date(VALUE))).toBe(expected);
    expect(localDate(VALUE)).toBe(expected);
  });

  it("prints a date with its time one way, with seconds only where asked", () => {
    const short = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(VALUE));
    const seconds = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(new Date(VALUE));
    expect(formatDateTime(VALUE)).toBe(short);
    expect(formatDateTime(VALUE, { seconds: true })).toBe(seconds);
    expect(short).not.toBe(seconds);
  });

  it("shows a value it cannot read as it was given, never 'Invalid Date'", () => {
    expect(formatDate("not a date")).toBe("not a date");
    expect(formatDateTime("not a date")).toBe("not a date");
  });
});
