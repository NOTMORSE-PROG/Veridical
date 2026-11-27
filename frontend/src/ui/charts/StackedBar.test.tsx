import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StackedBar, type StackedBarSegment } from "./index";

const passMarks: StackedBarSegment[] = [
  { label: "met", value: 9, series: "a" },
  { label: "below", value: 4, series: "b" },
  { label: "pending", value: 2, series: "c" },
];

function segments() {
  return Array.from(document.querySelectorAll<SVGSVGElement>(".signal-chart-stack__bar svg"));
}

describe("StackedBar", () => {
  it("is a group named by its label, with the counts printed under the bar", () => {
    render(<StackedBar label="Capstone Manuscript Format" segments={passMarks} />);
    const group = screen.getByRole("group", { name: "Capstone Manuscript Format" });
    const items = within(group).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["9met", "4below", "2pending"]);
  });

  it("sizes segments as shares of the total in the given order", () => {
    render(<StackedBar segments={passMarks} />);
    expect(segments().map((svg) => svg.getAttribute("width"))).toEqual(["60%", "26.667%", "13.333%"]);
  });

  it("tells series apart by more than colour: solid, mid-tone and hatch", () => {
    render(<StackedBar segments={passMarks} />);
    const [a, b, c] = segments();
    expect(a).toHaveClass("signal-chart-segment--a");
    expect(a.querySelector("rect")).toHaveClass("signal-chart-fill--a");
    expect(b.querySelector("rect")).toHaveClass("signal-chart-fill--b");
    const pattern = c.querySelector("pattern");
    expect(pattern).not.toBeNull();
    expect(pattern!.querySelector("line")).toHaveClass("signal-chart-hatch__line");
    expect(c.querySelector("rect[fill]")).toHaveAttribute("fill", `url(#${pattern!.id})`);
    // The legend swatch repeats the same mark, hatch included.
    expect(document.querySelectorAll(".signal-chart-swatch--c pattern")).toHaveLength(1);
    for (const svg of document.querySelectorAll("svg")) {
      expect(svg).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("gives each hatch its own pattern id when several bars share a page", () => {
    render(
      <>
        <StackedBar segments={passMarks} />
        <StackedBar segments={passMarks} />
      </>,
    );
    const ids = Array.from(document.querySelectorAll("pattern")).map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("leaves a zero segment out of the bar but keeps it in the counts", () => {
    render(<StackedBar segments={[{ label: "met", value: 6, series: "a" }, { label: "below", value: 0, series: "b" }]} formatValue={(v) => `${v} manuscripts`} />);
    expect(segments()).toHaveLength(1);
    expect(segments()[0]).toHaveAttribute("width", "100%");
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["6 manuscriptsmet", "0 manuscriptsbelow"]);
  });

  it("shows an empty track and zero counts when nothing has been counted", () => {
    render(<StackedBar segments={[{ label: "submitted", value: 0, series: "a" }, { label: "started", value: 0, series: "b" }]} />);
    expect(segments()).toHaveLength(0);
    expect(document.querySelector(".signal-chart-stack__track")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["0submitted", "0started"]);
  });

  it("never prints a percentage", () => {
    render(<StackedBar label="CS" segments={passMarks} />);
    expect(document.body.textContent).not.toContain("%");
  });
});
