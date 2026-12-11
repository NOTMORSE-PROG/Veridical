// Criterion record list (read-only for the instructor); the judging flow lives on the panel desk.
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ResultRowCommon } from "../api/types";
import { renderWithReviewProviders as renderWithProviders } from "../test/renderWithProviders";
import { SignalCriteriaResults } from "./SignalReviewSections";

describe("criterion record count", () => {
  it.each([false, true])("names only an actual document exclusion, not generic N/A (excluded=%s)", (excluded) => {
    const row: ResultRowCommon = { criterion_id: 1, text: "Custom criterion", type: "semantic", kind: "semantic", weight: 1,
      weight_importance: "med", outcome: "not_applicable", score: null, basis: "llm", anchor: null,
      reasoning: null, reason: null, evidence: [], resolution: excluded ? {
        type: "needs_document", reason: "A separate demonstration is required.", ai_majority_verdict: null,
      } : null };
    renderWithProviders(<SignalCriteriaResults results={[row]} checkRunId={5} />);
    if (excluded) {
      expect(screen.getByText("Excluded from readiness calculation: needs another document. No grade recorded.")).toBeVisible();
      expect(screen.getByText("A separate demonstration is required.")).toBeVisible();
    } else expect(screen.queryByText(/Excluded from readiness calculation: needs another document/)).not.toBeInTheDocument();
  });
  // In the private list a waiting criterion is a link to step 1, where these details are shown.
  it.each([true])("keeps system notes distinct from absent academic basis in criterion records (shared=%s)", (publicView) => {
    const row: ResultRowCommon = { criterion_id: 1, text: "Custom criterion", type: "semantic", kind: "semantic", weight: 1,
      weight_importance: "med", outcome: "escalated", score: null, basis: "llm", anchor: null,
      reasoning: " \n\t ", reason: "No winning grade", evidence: [], resolved: false };
    renderWithProviders(<SignalCriteriaResults results={[row]} checkRunId={5} publicView={publicView} />);
    fireEvent.click(document.getElementById("signal-criterion-evidence-5-1")!);
    expect(screen.getByText("No AI explanation is available for this review item.")).toBeVisible();
    expect(screen.getByText("No located excerpt is available for this review item.")).toBeVisible();
    expect(screen.getByText("No winning grade")).toBeVisible();
  });
  it.each([false, true])("V-081: five unassessed rows are records in private/shared view (%s)", (publicView) => {
    const results: ResultRowCommon[] = Array.from({ length: 5 }, (_, index) => ({
      criterion_id: index + 1, text: `Criterion ${index + 1}`, type: "semantic", kind: "semantic",
      weight: 1, weight_importance: "med", outcome: "quota_exhausted", score: null,
      basis: null, anchor: null, reasoning: null, reason: "Capacity reached", evidence: [],
    }));
    renderWithProviders(<SignalCriteriaResults results={results} checkRunId={18} publicView={publicView} />);
    expect(screen.getByRole("heading", { name: "Criterion records" })).toBeInTheDocument();
    expect(screen.getByText("5 records")).toBeInTheDocument();
    expect(screen.getAllByText("Not assessed: capacity reached")).toHaveLength(5);
    expect(screen.queryByText("All assessed criteria")).not.toBeInTheDocument();
  });
});

