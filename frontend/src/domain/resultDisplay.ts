// How one criterion result reads: its label, the tone of its chip and an
// optional caption. One place decides this for the instructor's review and
// for the read-only adviser view, so the two cannot drift apart.
import type { ResultRowCommon } from "../api/types";

// "attention" is system or process state only, never a finding against the
// manuscript, so a criterion Fail uses "danger" and half credit "caution".
export type ResultTone = "success" | "info" | "level" | "neutral" | "attention" | "caution" | "danger";

/**
 * Who decided this row. An instructor's resolution always wins over the
 * engine that first tried, and failed, to decide it. The backend PDF export
 * implements the same rule; both are checked against one shared fixture
 * (tests/fixtures/source_caption_cases.json).
 */
export function sourceCaption(row: ResultRowCommon): string {
  // The public adviser view never carries the private resolution text, only
  // the fact that the instructor resolved the row.
  if (row.resolution || row.resolved) return "Resolved by instructor";
  // A criterion that cannot be assessed from the document is never graded.
  // Its `kind` is bookkeeping only, so `type` is checked first.
  if (row.type === "not_assessable") return "Not checked";
  return row.kind === "structural" ? "Rule-checked" : "AI-graded";
}

export function resultDisplay(
  row: ResultRowCommon,
): { label: string; tone: ResultTone; caption?: string } {
  // A levelled criterion's judgment is its level name, not Pass or Fail. It
  // is a decided, informational rung, so it never uses the in-progress tone.
  if (row.level) {
    return {
      label: row.level.name,
      tone: "level",
      caption: `${row.level.points}/${row.level.max_points} pts`,
    };
  }
  const isPartial = row.outcome === "passed" && row.score !== null && Math.round(row.score) === 50;
  if (isPartial) {
    return {
      label: "Partial",
      tone: "caution",
      caption: "Counted as 50% credit toward this criterion's weight.",
    };
  }
  switch (row.outcome) {
    case "passed":
      return { label: "Pass", tone: "success" };
    case "failed":
      return { label: "Fail", tone: "danger" };
    case "not_applicable":
      // A defense-day or physical requirement reads differently from an
      // ordinary "not applicable", which could also be a parsing gap.
      if (row.type === "not_assessable") {
        return {
          label: "Not from the document",
          tone: "neutral",
          caption: "This is observed at the defense, not checked from the manuscript.",
        };
      }
      return { label: "Not applicable", tone: "neutral" };
    case "unverifiable":
      return {
        label: "Unverifiable",
        tone: "neutral",
        caption: "VERIDICAL could not automatically check this criterion.",
      };
    // The adviser view receives every row, so a reader must never see a bare
    // internal outcome with no explanation.
    case "escalated":
      return {
        label: "Needs review",
        tone: "neutral",
        caption: "The instructor has not resolved this criterion yet.",
      };
    case "quota_exhausted":
      return {
        label: "Needs review",
        tone: "neutral",
        caption:
          "VERIDICAL couldn't grade this criterion today. The instructor will resolve it manually or run the check again later.",
      };
    case "api_down":
      return {
        label: "Needs review",
        tone: "neutral",
        caption:
          "VERIDICAL couldn't reach its AI service to grade this criterion. The instructor will resolve it manually or run the check again later.",
      };
    default:
      return { label: row.outcome, tone: "neutral" };
  }
}
