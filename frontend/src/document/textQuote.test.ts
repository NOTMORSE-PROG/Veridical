import { describe, expect, it } from "vitest";
import { excerptWords, findQuote, textSegments } from "./textQuote";

describe("finding words in a paragraph", () => {
  const text = "The system was evaluated.  The system was tested twice.";

  it("finds a unique quote and reports its place in the original text", () => {
    const range = findQuote(text, "was tested twice");
    expect(text.slice(range!.start, range!.end)).toBe("was tested twice");
  });

  it("matches across a different run of spaces", () => {
    const range = findQuote(text, "evaluated. The system");
    expect(text.slice(range!.start, range!.end)).toBe("evaluated.  The system");
  });

  it("picks the occurrence whose neighbours match, and none without them", () => {
    expect(findQuote(text, "The system")).toBeNull();
    const second = findQuote(text, "The system", "evaluated.", "was tested");
    expect(second!.start).toBe(text.lastIndexOf("The system"));
    const first = findQuote(text, "The system", null, "was evaluated");
    expect(first!.start).toBe(0);
    expect(findQuote(text, "The system", "nowhere", null)).toBeNull();
  });

  it("returns null for words that are not there", () => {
    expect(findQuote(text, "something else")).toBeNull();
    expect(findQuote(text, "   ")).toBeNull();
  });

  it("drops the ellipses a long excerpt is cut with", () => {
    expect(excerptWords("... was tested twice\u2026")).toBe("was tested twice");
  });

  it("cuts the text where marks begin and end", () => {
    const parts = textSegments("abcdef", [{ start: 2, end: 4, findingIds: [1], commentIds: [], selected: true }]);
    expect(parts.map((part) => [part.text, part.findingIds.length])).toEqual([["ab", 0], ["cd", 1], ["ef", 0]]);
  });
});
