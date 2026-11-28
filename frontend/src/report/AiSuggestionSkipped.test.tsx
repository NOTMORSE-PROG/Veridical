import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AiSuggestionDisclosure } from "./AiSuggestion";

describe("level explanation skipped (V-109)", () => {
  it("says why a row has no explanation when the step skipped it", () => {
    const { rerender, container } = render(<AiSuggestionDisclosure suggestion={null} skippedReason="quota" criterionText="Criterion" />);
    expect(screen.getByText("No explanation: skipped to save AI calls for today.")).toBeInTheDocument();
    rerender(<AiSuggestionDisclosure suggestion={null} skippedReason="failed" criterionText="Criterion" />);
    expect(screen.getByText("No explanation: the explanation step did not return a usable answer.")).toBeInTheDocument();
    rerender(<AiSuggestionDisclosure suggestion={null} criterionText="Criterion" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the explanation itself when there is one", () => {
    render(<AiSuggestionDisclosure criterionText="Criterion" skippedReason={null}
      suggestion={{ level_rationale: "Compares three findings.", next_level_gap: null, raise_actions: [], for_level: "Proficient", label: "Suggestion from automatic grading.", proposed_only: false }} />);
    expect(screen.getByRole("button", { name: /Why this level/ })).toBeInTheDocument();
    expect(screen.queryByText(/No explanation:/)).not.toBeInTheDocument();
  });
});
