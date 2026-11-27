import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "../../test/renderWithProviders";
import { BarChart, ChartCard, type BarChartItem } from "./index";

const bands: BarChartItem[] = [
  { label: "None", value: 11 },
  { label: "A few", value: 4 },
  { label: "Several", value: 2 },
  { label: "Many", value: 0 },
];

function bar(row: HTMLElement) {
  return row.querySelector<SVGSVGElement>("svg.signal-chart-segment");
}

describe("BarChart", () => {
  it("prints every label and value as text in a named list", () => {
    renderWithProviders(<BarChart label="Manuscripts by matched passages" items={bands} />);
    const list = screen.getByRole("list", { name: "Manuscripts by matched passages" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["None11", "A few4", "Several2", "Many0"]);
  });

  it("draws bars from zero on one shared scale, and no bar for a zero", () => {
    renderWithProviders(<BarChart label="Bands" items={bands} />);
    const rows = screen.getAllByRole("listitem");
    expect(bar(rows[0])).toHaveAttribute("width", "100%");
    expect(bar(rows[1])).toHaveAttribute("width", "36.364%");
    expect(bar(rows[2])).toHaveAttribute("width", "18.182%");
    expect(bar(rows[3])).toBeNull();
    expect(rows[3]).toHaveTextContent("0");
  });

  it("hides the picture from assistive technology and fills it with series A", () => {
    renderWithProviders(<BarChart label="Bands" items={bands} />);
    const svg = bar(screen.getAllByRole("listitem")[0])!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(svg).toHaveClass("signal-chart-segment--a");
    expect(svg.querySelector("rect")).toHaveClass("signal-chart-fill--a");
  });

  it("makes the HTML label the link when a filtered destination exists, and keeps it in tab order", () => {
    renderWithProviders(
      <BarChart label="Records" items={[{ label: "Record title A", value: 5, to: "/library/7" }, { label: "Library record #41", value: 2 }]} />,
    );
    const link = screen.getByRole("link", { name: "Record title A" });
    expect(link).toHaveAttribute("href", "/library/7");
    link.focus();
    expect(link).toHaveFocus();
    expect(screen.queryByRole("link", { name: "Library record #41" })).not.toBeInTheDocument();
  });

  it("formats values with the page's words", () => {
    renderWithProviders(<BarChart label="Records" items={[{ label: "A", value: 1 }]} valueLabel={(v) => `${v} match`} />);
    expect(screen.getByRole("listitem")).toHaveTextContent("A1 match");
  });

  it("draws a single item at full length", () => {
    renderWithProviders(<BarChart label="One" items={[{ label: "Only", value: 3 }]} />);
    expect(bar(screen.getByRole("listitem"))).toHaveAttribute("width", "100%");
  });

  it("prints zeros and draws nothing when every value is zero", () => {
    renderWithProviders(<BarChart label="Zeros" items={[{ label: "A", value: 0 }, { label: "B", value: 0 }]} />);
    expect(document.querySelectorAll("svg")).toHaveLength(0);
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual(["A0", "B0"]);
  });

  it("renders nothing for no items, so the card can show its empty line", () => {
    renderWithProviders(<BarChart label="Empty" items={[]} />);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("sits in a ChartCard with a takeaway and a table holding every number", () => {
    renderWithProviders(
      <ChartCard
        title="Manuscripts by matched passages"
        takeaway="11 of 17 have no matched passage."
        table={{ caption: "Manuscripts by matched passages", columns: ["Band", "Manuscripts"], rows: bands.map((b) => [b.label, b.value]) }}
      >
        <BarChart label="Manuscripts by matched passages" items={bands} />
      </ChartCard>,
    );
    expect(screen.getByText("11 of 17 have no matched passage.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "View as table" }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    expect(within(table).getByRole("rowheader", { name: "Many" })).toBeVisible();
  });
});
