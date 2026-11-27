import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChartCard, ChartLegend, StackedBar } from "./index";

const table = {
  caption: "Panel score sheets by state",
  columns: ["State", "Sheets"],
  rows: [["Submitted", 9], ["Started", 2], ["Not started", 3]],
} as const;

function renderCard() {
  return render(
    <ChartCard
      title="Panel score sheets"
      takeaway="9 of 14 sheets submitted."
      table={table}
      note="Waiting longest: Group Alpha (2)."
      footerLink={<a href="/panel">Open Panel</a>}
    >
      <StackedBar
        segments={[
          { label: "submitted", value: 9, series: "a" },
          { label: "started", value: 2, series: "b" },
          { label: "not started", value: 3, series: "c" },
        ]}
      />
    </ChartCard>,
  );
}

describe("ChartCard", () => {
  it("is a region named by its title with the takeaway as a sentence", () => {
    renderCard();
    const region = screen.getByRole("region", { name: "Panel score sheets" });
    expect(within(region).getByRole("heading", { level: 3, name: "Panel score sheets" })).toBeVisible();
    expect(within(region).getByText("9 of 14 sheets submitted.")).toBeVisible();
    expect(within(region).getByText("Waiting longest: Group Alpha (2).")).toBeVisible();
    expect(within(region).getByRole("link", { name: "Open Panel" })).toBeVisible();
  });

  it("keeps the table closed until asked, then shows every number with scoped headers", () => {
    renderCard();
    const toggle = screen.getByRole("button", { name: "View as table" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const tableEl = screen.getByRole("table", { name: "Panel score sheets by state" });
    expect(within(tableEl).getByRole("columnheader", { name: "Sheets" })).toHaveAttribute("scope", "col");
    expect(within(tableEl).getByRole("rowheader", { name: "Not started" })).toHaveAttribute("scope", "row");
    expect(within(tableEl).getByRole("cell", { name: "9" })).toBeVisible();
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).toBe(
      screen.getByRole("region", { name: "Panel score sheets by state" }),
    );
  });

  it("puts View as table straight after the chart content in tab order", () => {
    render(
      <ChartCard
        title="Readiness"
        takeaway="2 checked."
        table={table}
        legend={<ChartLegend items={[{ label: "Ready", value: 2, mark: { kind: "band", band: "ready" } }]} />}
        footerLink={<a href="/dashboard">All manuscripts</a>}
      >
        <a href="/dashboard?band=ready">Ready</a>
      </ChartCard>,
    );
    const focusables = Array.from(
      document.querySelectorAll<HTMLElement>("a[href], button, [tabindex]:not([tabindex='-1'])"),
    ).filter((el) => !el.closest("[hidden]"));
    expect(focusables.map((el) => el.textContent)).toEqual(["Ready", "View as table", "All manuscripts"]);
    const toggle = screen.getByRole("button", { name: "View as table" });
    toggle.focus();
    expect(toggle).toHaveFocus();
  });

  it("shows only its empty line, with no chart, legend or table, when there is nothing to draw", () => {
    render(
      <ChartCard
        title="Readiness of checked manuscripts"
        empty="No checked manuscripts yet."
        footerLink={<a href="/library">Open Library</a>}
      />,
    );
    expect(screen.getByText("No checked manuscripts yet.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "View as table" })).not.toBeInTheDocument();
    expect(document.querySelector("svg")).toBeNull();
    expect(screen.getByRole("link", { name: "Open Library" })).toBeVisible();
  });

  it("lets a page set the heading level", () => {
    render(<ChartCard title="Quota" headingLevel={2} empty="Nothing yet." />);
    expect(screen.getByRole("heading", { level: 2, name: "Quota" })).toBeVisible();
  });
});

describe("ChartLegend", () => {
  it("prints each count with the unit the page gives it, never a percentage", () => {
    render(
      <ChartLegend
        formatValue={(value) => `${value} ${value === 1 ? "manuscript" : "manuscripts"}`}
        items={[
          { label: "Ready", value: 6, mark: { kind: "band", band: "ready" } },
          { label: "Not Ready", value: 1, mark: { kind: "band", band: "not_ready" } },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Ready6 manuscripts");
    expect(items[1]).toHaveTextContent("Not Ready1 manuscript");
    expect(document.body.textContent).not.toContain("%");
  });

  it("can be a key with no counts", () => {
    render(<ChartLegend items={[{ label: "met", mark: { kind: "series", series: "a" } }]} />);
    expect(screen.getByRole("listitem")).toHaveTextContent(/^met$/);
  });

  it("renders nothing for no items", () => {
    const { container } = render(<ChartLegend items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
