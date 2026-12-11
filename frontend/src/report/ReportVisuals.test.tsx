import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  Checklist,
  ChecklistItem,
  CriteriaProgressBar,
  CriterionStateChip,
  EvidenceCount,
  LevelChip, LevelSteps,
  PointsBar,
  PointsBarKey,
  ReadinessBandLarge,
} from "./ReportVisuals";
import { criteriaProgress, levelPointSteps, levelScaleSteps, pointsBar } from "./reportVisualData";

describe("points bar drawing", () => {
  it("draws recorded points solid, with the fill and the pass-mark tick where the numbers put them", () => {
    render(<PointsBar model={pointsBar(19, 36, 80, "recorded")} />);
    const bar = screen.getByTestId("points-bar");
    // Decorative: the numbers are printed beside it.
    expect(bar).toHaveAttribute("aria-hidden", "true");
    expect(bar).toHaveAttribute("data-basis", "recorded");
    const fill = bar.querySelector("[data-part='fill']")!;
    expect(fill.tagName.toLowerCase()).toBe("rect");
    expect(fill).toHaveAttribute("width", "52.778%");
    const tick = bar.querySelector("[data-part='tick']")!;
    expect(tick).toHaveAttribute("x1", "80%");
    expect(tick).toHaveAttribute("x2", "80%");
  });

  it("draws suggested points in the quiet tint, never as the solid recorded fill", () => {
    render(<PointsBar model={pointsBar(7, 12, 75, "suggested")} />);
    const bar = screen.getByTestId("points-bar");
    expect(bar).toHaveAttribute("data-basis", "suggested");
    const fill = bar.querySelector("[data-part='fill']")!;
    expect(fill.tagName.toLowerCase()).toBe("svg");
    expect(fill).toHaveAttribute("width", "58.333%");
    expect(fill.querySelector(".signal-chart-fill--c")).not.toBeNull();
    expect(bar.querySelector(".signal-rv-points-bar__fill")).toBeNull();
  });

  it("prints the points and the pass mark beside the bar, in words", () => {
    render(<PointsBarKey basis="suggested" points="Suggested 7 of 12 points" passMark="Pass mark: 75 out of 100 (9 of 12 points)" />);
    expect(screen.getByText("Suggested 7 of 12 points")).toBeVisible();
    expect(screen.getByText("Pass mark: 75 out of 100 (9 of 12 points)")).toBeVisible();
    expect(document.body).not.toHaveTextContent("%");
  });
});

describe("level steps drawing", () => {
  it("shows a recorded level as filled steps with its name and points in words", () => {
    const { container } = render(<LevelSteps model={levelPointSteps({ name: "Proficient", ordinal: 3, points: 3, max_points: 4 })!} basis="recorded" />);
    expect(container.firstElementChild).toHaveAttribute("data-basis", "recorded");
    expect(container.querySelectorAll(".signal-rv-steps__step")).toHaveLength(4);
    expect(container.querySelectorAll(".signal-rv-steps__step[data-reached='true']")).toHaveLength(3);
    expect(screen.getByText("Proficient, 3 of 4 points")).toBeVisible();
  });

  it("marks a proposed level as proposed, so it is not drawn as recorded", () => {
    const { container } = render(<LevelSteps model={levelPointSteps({ name: "Developing", ordinal: 2, points: 2, max_points: 4 })!} basis="proposed" />);
    expect(container.firstElementChild).toHaveAttribute("data-basis", "proposed");
  });

  it("names every level of the rubric's own scale and keeps a spoken summary", () => {
    const model = levelScaleSteps([
      { level: 1, name: "Not met", descriptor: "", points: 0 },
      { level: 2, name: "Partly met", descriptor: "", points: 1 },
      { level: 3, name: "Met", descriptor: "", points: 2 },
    ])!;
    const { container } = render(<LevelSteps model={model} basis="none" label="sr" />);
    expect(Array.from(container.querySelectorAll(".signal-rv-steps__name")).map((node) => node.textContent)).toEqual(["Not met", "Partly met", "Met"]);
    // Nothing is marked before a level is recorded.
    expect(container.querySelector("[data-current='true']")).toBeNull();
    expect(screen.getByText("3 levels: Not met, Partly met, Met")).toHaveClass("signal-visually-hidden");
  });
});

describe("criterion chips", () => {
  it("gives every state a word and an icon", () => {
    render(<><CriterionStateChip state="confirmed" /><CriterionStateChip state="proposed" /><CriterionStateChip state="waiting" /><CriterionStateChip state="not_assessed" /></>);
    for (const word of ["Confirmed", "Proposed", "No system level", "Not assessed"]) {
      const chip = screen.getByText(word).closest(".signal-status-chip")!;
      expect(chip.querySelector("svg")).not.toBeNull();
    }
  });

  it("counts quoted passages in words", () => {
    render(<><EvidenceCount count={0} /><EvidenceCount count={1} /><EvidenceCount count={3} /></>);
    expect(screen.getByText("No quoted passage")).toBeVisible();
    expect(screen.getByText("1 quoted passage")).toBeVisible();
    expect(screen.getByText("3 quoted passages")).toBeVisible();
  });
});

describe("criteria progress bar", () => {
  it("prints each part's count under the bar and one sentence for assistive technology", () => {
    const model = criteriaProgress({
      results: Array.from({ length: 8 }, () => ({ outcome: "escalated", resolution: null })) as never,
      pending_review_count: 7, n_criteria_confirmed: 1, n_criteria_proposed: 5,
    });
    const { container } = render(<CriteriaProgressBar model={model} />);
    expect(screen.getByText("8 criteria: 1 confirmed, 5 proposed, 2 not graded. 7 with no system level.")).toHaveClass("signal-visually-hidden");
    const legend = container.querySelector(".signal-chart-legend")!;
    expect(legend).toHaveTextContent("confirmed");
    expect(legend).toHaveTextContent("proposed");
    expect(legend).toHaveTextContent("not graded");
    // Three parts are drawn: dark, pale and mid-tone.
    expect(container.querySelectorAll(".signal-chart-segment")).toHaveLength(3);
    expect(container.querySelector(".signal-chart-segment--c .signal-chart-fill--c")).not.toBeNull();
  });
});

describe("checklist", () => {
  it("says each line's state in words as well as by its icon", () => {
    render(<Checklist label="Before you decide">
      <ChecklistItem state="attention" label="Criteria that need you" value={2} />
      <ChecklistItem state="done" label="Open findings marked High" value={0} />
      <ChecklistItem state="note" label="Assessment limits" value={3} />
    </Checklist>);
    const items = within(screen.getByRole("list", { name: "Before you decide" })).getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-state"))).toEqual(["attention", "done", "note"]);
    expect(items[0]).toHaveTextContent("Needs attention: Criteria that need you2");
    expect(items[1]).toHaveTextContent("Clear: Open findings marked High0");
    expect(items[2]).toHaveTextContent("For your information: Assessment limits3");
  });
});

describe("readiness band, large", () => {
  it("is the named band with its own icon, never a number", () => {
    const { container } = render(<ReadinessBandLarge status="conditionally_ready" />);
    expect(container.firstElementChild).toHaveClass("signal-rv-band--conditionally-ready");
    expect(screen.getByText("Conditionally Ready")).toBeVisible();
    expect(container.querySelector("svg.signal-chart-glyph--conditionally-ready")).not.toBeNull();
    expect(container).not.toHaveTextContent(/\d/);
  });
});

describe("level chip", () => {
  it("names the level and its position as one chip, or says no level yet", () => {
    const { rerender } = render(<LevelChip model={levelPointSteps({ name: "BEGINNER 1", ordinal: 1, points: 1, max_points: 4 })} />);
    expect(screen.getByText("BEGINNER 1, 1 of 4 points")).toBeVisible();
    rerender(<LevelChip model={null} />);
    expect(screen.getByText("No level yet")).toBeVisible();
    expect(document.querySelector(".signal-rv-steps")).toBeNull();
  });
});
