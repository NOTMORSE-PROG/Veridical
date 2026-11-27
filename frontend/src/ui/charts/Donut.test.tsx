import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChartCard, Donut, orderDonutSegments, type DonutSegment } from "./index";

const readiness: DonutSegment[] = [
  { band: "needs_review", value: 5 },
  { band: "ready", value: 6 },
  { band: "not_ready", value: 2 },
  { band: "conditionally_ready", value: 4 },
];

function arcs() {
  return Array.from(document.querySelectorAll<SVGCircleElement>("g circle.signal-chart-ring"));
}

describe("Donut", () => {
  it("lists the bands in fixed order with their counts, whatever order the data came in", () => {
    render(<Donut segments={readiness} centerValue={17} centerLabel="checked" />);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Ready6",
      "Conditionally Ready4",
      "Not Ready2",
      "Needs Review5",
    ]);
    expect(orderDonutSegments(readiness).map((s) => s.band)).toEqual([
      "ready", "conditionally_ready", "not_ready", "needs_review",
    ]);
  });

  it("prints the total in the centre as text", () => {
    render(<Donut segments={readiness} centerValue={17} centerLabel="checked" />);
    expect(screen.getByText("17")).toBeVisible();
    expect(screen.getByText("checked")).toBeVisible();
  });

  it("draws one arc per band in band order, starting at twelve o'clock", () => {
    render(<Donut segments={readiness} centerValue={17} centerLabel="checked" />);
    expect(arcs().map((arc) => arc.getAttribute("class"))).toEqual([
      "signal-chart-ring signal-chart-ring--ready",
      "signal-chart-ring signal-chart-ring--conditionally-ready",
      "signal-chart-ring signal-chart-ring--not-ready",
      "signal-chart-ring signal-chart-ring--needs-review",
    ]);
    expect(document.querySelector("g[transform]")).toHaveAttribute("transform", "rotate(-90 50 50)");
    // Neighbours are kept apart by a gap: the first arc starts just past zero.
    expect(Number(arcs()[0].getAttribute("stroke-dashoffset"))).toBeLessThan(0);
    // No muted track under the arcs, so the gaps show the surface.
    expect(document.querySelector(".signal-chart-ring--track")).toBeNull();
  });

  it("carries each band's icon on segments of at least 8 percent, and in the legend", () => {
    render(
      <Donut
        segments={[{ band: "ready", value: 95 }, { band: "not_ready", value: 5 }]}
        centerValue={100}
        centerLabel="checked"
      />,
    );
    const ringIcons = document.querySelectorAll(".signal-chart-donut__icon .signal-chart-glyph");
    expect(ringIcons).toHaveLength(1);
    expect(ringIcons[0]).toHaveClass("signal-chart-glyph--ready");
    const legendIcons = document.querySelectorAll(".signal-chart-legend .signal-chart-glyph");
    expect(Array.from(legendIcons).map((icon) => icon.getAttribute("class"))).toEqual([
      "signal-chart-glyph signal-chart-glyph--ready signal-chart-glyph--standalone",
      "signal-chart-glyph signal-chart-glyph--not-ready signal-chart-glyph--standalone",
    ]);
  });

  it("gives every band a different icon shape, so colour is never the only cue", () => {
    render(<Donut segments={readiness} centerValue={17} centerLabel="checked" />);
    const shapes = Array.from(document.querySelectorAll(".signal-chart-legend .signal-chart-glyph")).map(
      (icon) => icon.innerHTML,
    );
    expect(new Set(shapes).size).toBe(4);
  });

  it("fills the ring with one band, with no gap, when only one band has manuscripts", () => {
    render(<Donut segments={[{ band: "ready", value: 3 }, { band: "not_ready", value: 0 }]} centerValue={3} centerLabel="checked" />);
    expect(arcs()).toHaveLength(1);
    expect(arcs()[0]).toHaveAttribute("stroke-dashoffset", "0");
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Ready3", "Not Ready0"]);
  });

  it("shows only the muted track when no manuscript has a verdict", () => {
    render(<Donut segments={[{ band: "ready", value: 0 }]} centerValue={0} centerLabel="checked" />);
    expect(arcs()).toHaveLength(0);
    expect(document.querySelector(".signal-chart-ring--track")).toBeInTheDocument();
  });

  it("hides the ring from assistive technology and never prints a share", () => {
    render(
      <ChartCard
        title="Readiness of checked manuscripts"
        takeaway="17 checked. Most are Ready."
        note="4 manuscripts have no verdict yet."
        table={{ caption: "Readiness of checked manuscripts", columns: ["Band", "Manuscripts"], rows: orderDonutSegments(readiness).map((s) => [s.band, s.value]) }}
      >
        <Donut segments={readiness} centerValue={17} centerLabel="checked" formatValue={(v) => `${v} manuscripts`} />
      </ChartCard>,
    );
    const svg = document.querySelector(".signal-chart-donut__svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(screen.getByText("4 manuscripts have no verdict yet.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "View as table" }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(5);
    expect(document.body.textContent).not.toContain("%");
  });
});
