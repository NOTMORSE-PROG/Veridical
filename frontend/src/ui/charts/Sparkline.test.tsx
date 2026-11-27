import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CHART_SPARKLINE } from "./chartGeometry";
import { Sparkline, sparklineCoordinates, type SparklinePoint } from "./index";

const weeks: SparklinePoint[] = [2, 3, 1, 6, 4, 5, 3, 4].map((value, index) => ({ label: `Week ${index + 1}`, value }));

describe("Sparkline", () => {
  it("states its meaning in the summary sentence and hides the line from assistive technology", () => {
    render(<Sparkline points={weeks} summary="Most in a week: 6." />);
    expect(screen.getByText("Most in a week: 6.")).toBeVisible();
    const svg = document.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
  });

  it("draws one line through every point and a dot on the last", () => {
    render(<Sparkline points={weeks} summary="Most in a week: 6." />);
    const polyline = document.querySelector("polyline")!;
    expect(polyline.getAttribute("points")!.split(" ")).toHaveLength(8);
    const coordinates = sparklineCoordinates(weeks);
    const dot = document.querySelector("circle")!;
    expect(Number(dot.getAttribute("cx"))).toBeCloseTo(coordinates[7].x);
    expect(Number(dot.getAttribute("cy"))).toBeCloseTo(coordinates[7].y);
  });

  it("puts the highest value at the top and the lowest at the bottom, inside the box", () => {
    const coordinates = sparklineCoordinates(weeks);
    const ys = coordinates.map((c) => c.y);
    expect(Math.min(...ys)).toBe(ys[3]);
    expect(Math.max(...ys)).toBe(ys[2]);
    for (const { x, y } of coordinates) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(CHART_SPARKLINE.width);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(CHART_SPARKLINE.height);
    }
  });

  it("draws a flat series through the middle", () => {
    const ys = sparklineCoordinates([{ label: "a", value: 2 }, { label: "b", value: 2 }]).map((c) => c.y);
    expect(ys).toEqual([CHART_SPARKLINE.height / 2, CHART_SPARKLINE.height / 2]);
  });

  it("draws only the dot for a single value", () => {
    render(<Sparkline points={[{ label: "Week 1", value: 4 }]} summary="4 checks finished this week." />);
    expect(document.querySelector("polyline")).toBeNull();
    expect(document.querySelector("circle")).toBeInTheDocument();
  });

  it("keeps only the sentence when there are no points", () => {
    render(<Sparkline points={[]} summary="No checks finished yet." />);
    expect(document.querySelector("svg")).toBeNull();
    expect(screen.getByText("No checks finished yet.")).toBeVisible();
  });
});
