// PageHeader, Panel and the status chip family: the shared parts every
// signed-in page composes.
import { render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { Button } from "./Button";
import { MeterBar } from "./MeterBar";
import { PageHeader } from "./PageHeader";
import { Panel } from "./Panel";
import { CountBadge, ImportanceBand, SeverityBand, StatusChip } from "./StatusChip";

describe("PageHeader", () => {
  it("renders one focusable H1 with no eyebrow, an optional purpose line and actions", () => {
    const ref = createRef<HTMLHeadingElement>();
    render(<PageHeader title="History" headingRef={ref} purpose={<p>What VERIDICAL and you did, and the files it keeps.</p>}
      actions={<Button variant="secondary">Export</Button>} />);
    const heading = screen.getByRole("heading", { level: 1, name: "History" });
    expect(ref.current).toBe(heading);
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.getByText("What VERIDICAL and you did, and the files it keeps.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
  });

  it("shows the breadcrumb only on a child page, ending on the current page", () => {
    render(<PageHeader title="Check progress" breadcrumb={[<a key="parent" href="/dashboard">Manuscripts</a>, "Group Alpha"]} />);
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("listitem");
    expect(crumbs).toHaveLength(2);
    expect(within(crumbs[0]).getByRole("link", { name: "Manuscripts" })).toHaveAttribute("href", "/dashboard");
    expect(crumbs[1]).toHaveAttribute("aria-current", "page");
    expect(crumbs[1]).toHaveTextContent("Group Alpha");
  });

  it("is one bar on a workbench route: back, title with its full text, stepper and actions", () => {
    render(<PageHeader variant="compact" title="Group Alpha: alpha_capstone.pdf" titleText="Group Alpha: alpha_capstone.pdf"
      back={<a href="/dashboard">Manuscripts</a>} stepper={<nav aria-label="Process for this manuscript" />}
      meta={<span>Needs Review</span>} actions={<a href="/report/12">Open report</a>} />);
    const header = screen.getByRole("banner");
    expect(header).toHaveClass("signal-page-header--compact");
    expect(within(header).getByRole("heading", { level: 1 })).toHaveAttribute("title", "Group Alpha: alpha_capstone.pdf");
    expect(within(header).getByRole("link", { name: "Manuscripts" })).toBeInTheDocument();
    expect(within(header).getByRole("navigation", { name: "Process for this manuscript" })).toBeInTheDocument();
    expect(within(header).getByRole("link", { name: "Open report" })).toBeInTheDocument();
  });
});

describe("Panel", () => {
  it("is a region named by its title, with a count, actions and a footer", () => {
    render(<Panel title="Stages" headingId="stages-heading" count={<CountBadge value={5} label=", 5 stages" />}
      actions={<Button variant="quiet">Refresh</Button>} footer={<Button variant="secondary">Cancel check</Button>}>
      <p>Body</p>
    </Panel>);
    const region = screen.getByRole("region", { name: "Stages" });
    expect(within(region).getByRole("heading", { level: 2, name: "Stages" })).toBeInTheDocument();
    expect(within(region).getByText("Body")).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Cancel check" }).closest(".signal-panel__footer")).not.toBeNull();
  });

  it("uses the heading level the page structure needs and a flush body for tables", () => {
    const { container } = render(<Panel title="This check" headingLevel={3} flush><table /></Panel>);
    expect(screen.getByRole("heading", { level: 3, name: "This check" })).toBeInTheDocument();
    expect(container.querySelector(".signal-panel__body--flush")).not.toBeNull();
  });

  it("marks the selected item of a master list in more than colour", () => {
    const { container } = render(<Panel as="div" selected><a href="/rubric?family=a">Capstone Manuscript Format</a></Panel>);
    const panel = container.querySelector(".signal-panel")!;
    expect(panel).toHaveAttribute("aria-current", "true");
    expect(panel).toHaveClass("signal-panel--selected");
  });
});

describe("status chip family", () => {
  it.each(["neutral", "info", "success", "warning", "danger"] as const)("draws the %s chip with an icon and its word", (tone) => {
    const { container } = render(<StatusChip tone={tone}>Stored copy found</StatusChip>);
    const chip = container.querySelector(".signal-status-chip")!;
    expect(chip).toHaveClass(`signal-status-chip--${tone}`);
    expect(chip.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(chip).toHaveTextContent("Stored copy found");
  });

  it("reads a count with what it counts", () => {
    render(<CountBadge value={1234} label=", 1,234 need you" />);
    expect(screen.getByText(", 1,234 need you")).toBeInTheDocument();
    expect(screen.getByText((1234).toLocaleString())).toHaveAttribute("aria-hidden", "true");
  });

  it.each([["low", 1, "Low severity"], ["med", 2, "Medium severity"], ["high", 3, "High severity"]] as const)(
    "shows %s severity as bars and a word",
    (severity, bars, label) => {
      const { container } = render(<SeverityBand severity={severity} />);
      expect(screen.getByText(label)).toBeInTheDocument();
      expect(container.querySelectorAll(".signal-level-bars [data-filled='true']")).toHaveLength(bars);
      expect(container.querySelector(".signal-level-bars")).toHaveAttribute("aria-hidden", "true");
    },
  );

  it("shows importance with the same bars in neutral ink, never as severity", () => {
    const { container } = render(<ImportanceBand importance="high" />);
    expect(screen.getByText("High importance")).toBeInTheDocument();
    expect(container.querySelector(".signal-severity-band--importance")).not.toBeNull();
    expect(container.querySelector(".signal-severity-band--high")).toBeNull();
  });
});

describe("MeterBar", () => {
  it("is decoration with a clamped proportion", () => {
    const { container } = render(<MeterBar value={300} max={260} />);
    const meter = container.querySelector("progress")!;
    expect(meter).toHaveAttribute("aria-hidden", "true");
    expect(meter.value).toBe(260);
    expect(meter.max).toBe(260);
  });
});

describe("Button", () => {
  it("draws a stop action as an outline, not a filled red button", () => {
    render(<Button variant="danger-outline">Cancel check</Button>);
    expect(screen.getByRole("button", { name: "Cancel check" })).toHaveClass("signal-button--danger-outline");
  });
});
