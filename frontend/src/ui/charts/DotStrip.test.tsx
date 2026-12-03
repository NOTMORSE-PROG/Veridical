import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DotStrip, describeDotStrip } from "./index";

const levels = ["Beginning", "Developing", "Proficient", "Exemplary"];
const marks = [
  { initials: "AB", level: "Proficient" },
  { initials: "CD", level: "Proficient" },
  { initials: "EF", level: "Developing" },
];

describe("DotStrip", () => {
  it("says who chose what in words, for screen readers", () => {
    render(<DotStrip label="Criterion 3" levels={levels} marks={marks} suggested="Proficient" />);
    expect(
      screen.getByText("Criterion 3. Developing: EF. Proficient: AB, CD. AI suggestion: Proficient."),
    ).toBeInTheDocument();
  });

  it("hides the drawn scale from assistive technology", () => {
    render(<DotStrip levels={levels} marks={marks} />);
    expect(document.querySelector(".signal-chart-dotstrip__scale")).toHaveAttribute("aria-hidden", "true");
    for (const svg of document.querySelectorAll("svg")) {
      expect(svg).toHaveAttribute("focusable", "false");
    }
  });

  it("draws one tick per level and a dot with initials per panelist", () => {
    render(<DotStrip levels={levels} marks={marks} />);
    expect(document.querySelectorAll(".signal-chart-dotstrip__level")).toHaveLength(4);
    expect(document.querySelectorAll(".signal-chart-dotstrip__marks .signal-chart-dot")).toHaveLength(3);
    const initials = Array.from(document.querySelectorAll(".signal-chart-dotstrip__initials")).map((n) => n.textContent);
    expect(initials).toEqual(["EF", "AB", "CD"]);
  });

  it("draws the AI suggestion as an open diamond, a different shape from a panelist's dot", () => {
    render(<DotStrip levels={levels} marks={marks} suggested="Exemplary" />);
    const level = document.querySelectorAll(".signal-chart-dotstrip__level")[3];
    expect(level.querySelector(".signal-chart-diamond polygon")).toHaveClass("signal-chart-diamond__outline");
    expect(level.querySelector(".signal-chart-dot")).toBeNull();
    expect(screen.getByText("AI suggestion")).toBeVisible();
    expect(screen.getByText("Panelist")).toBeVisible();
  });

  it("can drop the key when a table shows it once for the whole column", () => {
    render(<DotStrip levels={levels} marks={marks} showLegend={false} />);
    expect(screen.queryByText("Panelist")).not.toBeInTheDocument();
  });

  it("handles no marks and a single mark", () => {
    expect(describeDotStrip({ levels, marks: [] })).toBe("No panel levels yet.");
    expect(describeDotStrip({ levels, marks: [{ initials: "GH", level: "Beginning" }] })).toBe("Beginning: GH.");
    expect(describeDotStrip({ levels, marks: [{ initials: "GH", name: "Gina Herrera", level: "Beginning" }] })).toBe("Beginning: Gina Herrera.");
  });

  it("names a mark whose level is not on the scale instead of dropping it", () => {
    expect(describeDotStrip({ levels, marks: [{ initials: "IJ", level: "Outstanding" }] })).toBe(
      "No panel levels yet. Not on this scale: IJ (Outstanding).",
    );
  });

  it("renders nothing without levels", () => {
    const { container } = render(<DotStrip levels={[]} marks={marks} />);
    expect(container).toBeEmptyDOMElement();
  });
});
