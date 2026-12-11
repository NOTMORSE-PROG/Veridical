// A static guard: the instructor's routes must not reach the judging code.
// The judging components and hooks were removed because the server now
// refuses those writes for an instructor; this keeps them from coming back
// by an import.
import { describe, expect, it } from "vitest";

const BANNED = [
  "FlagReviewActions", "StatCorrection", "ConfirmCitationSourceModal", "BulkFindingReview", "useBulkResolve",
  "RecordedJudgmentTools", "SignalDecisionPanel", "useDecisionReview", "useDecideReport", "useReopenReport", "useResolveEscalation",
  "useOverrideFlag", "useAnnotateFlag", "useConfirmFinding",
];

const FILES = import.meta.glob(["../**/*.{ts,tsx}", "!../**/*.test.*", "!../panelist/**", "!../test/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("the instructor side imports no judging code", () => {
  it("names none of the removed judging components or hooks outside the panelist desk", () => {
    expect(Object.keys(FILES).length).toBeGreaterThan(100);
    const hits = Object.entries(FILES).flatMap(([file, text]) =>
      BANNED.filter((name: string) => new RegExp(`\b${name}\b`).test(text)).map((name: string) => `${file}: ${name}`));
    expect(hits).toEqual([]);
  });
});
