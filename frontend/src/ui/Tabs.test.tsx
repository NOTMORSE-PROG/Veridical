import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { TabLinks, Tabs, type TabItem } from "./Tabs";
import { tabPanelProps } from "./tabIds";

type View = "criteria" | "findings" | "grades" | "decision";
const TABS: TabItem<View>[] = [
  { id: "criteria", label: "Criteria", count: 2, countLabel: "left" },
  { id: "findings", label: "Findings", count: 3, countLabel: "open" },
  { id: "grades", label: "Grades" },
  { id: "decision", label: "Decision", end: true },
];

function Fixture({ activation, onChange }: { activation?: "manual" | "automatic"; onChange?: (next: View) => void }) {
  const [value, setValue] = useState<View>("criteria");
  return <>
    <Tabs tabs={TABS} value={value} label="Review" idPrefix="review" activation={activation}
      onChange={(next) => { onChange?.(next); setValue(next); }} />
    <div {...tabPanelProps("review", value)}>{value} content</div>
  </>;
}

describe("Tabs", () => {
  it("exposes a labelled tab list with one selected tab that controls its panel", () => {
    render(<Fixture />);
    const list = screen.getByRole("tablist", { name: "Review" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false"]);
    const panel = screen.getByRole("tabpanel", { name: /Criteria/ });
    expect(tabs[0]).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveTextContent("criteria content");
  });

  it("names a tab by its label and what its count counts", () => {
    render(<Fixture />);
    expect(screen.getByRole("tab", { name: "Criteria, 2 left" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Grades" })).toBeInTheDocument();
  });

  it("keeps only the selected tab in the Tab order", () => {
    render(<Fixture />);
    expect(screen.getAllByRole("tab").map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it("moves focus with the arrow keys, Home and End without selecting (manual activation)", () => {
    const onChange = vi.fn();
    render(<Fixture onChange={onChange} />);
    const [criteria, findings, , decision] = screen.getAllByRole("tab");
    criteria.focus();
    fireEvent.keyDown(criteria, { key: "ArrowRight" });
    expect(findings).toHaveFocus();
    fireEvent.keyDown(findings, { key: "End" });
    expect(decision).toHaveFocus();
    fireEvent.keyDown(decision, { key: "ArrowRight" });
    expect(criteria).toHaveFocus();
    fireEvent.keyDown(criteria, { key: "ArrowLeft" });
    expect(decision).toHaveFocus();
    fireEvent.keyDown(decision, { key: "Home" });
    expect(criteria).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(criteria).toHaveAttribute("aria-selected", "true");
  });

  it("selects the focused tab on activation", () => {
    const onChange = vi.fn();
    render(<Fixture onChange={onChange} />);
    const findings = screen.getByRole("tab", { name: /Findings/ });
    fireEvent.click(findings);
    expect(onChange).toHaveBeenCalledWith("findings");
    expect(findings).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("findings content");
  });

  it("selects as focus moves when activation is automatic", () => {
    const onChange = vi.fn();
    render(<Fixture activation="automatic" onChange={onChange} />);
    const criteria = screen.getByRole("tab", { name: /Criteria/ });
    criteria.focus();
    fireEvent.keyDown(criteria, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("findings");
  });
});

describe("TabLinks", () => {
  it("draws sibling pages as links with the current page marked, not as tabs", () => {
    render(<MemoryRouter><TabLinks label="History sections" items={[
      { id: "activity", label: "Activity log", to: "/audit", current: true },
      { id: "stored-files", label: "Stored files", to: "/stored-files", current: false },
    ]} /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "History sections" });
    expect(within(nav).queryByRole("tab")).toBeNull();
    expect(within(nav).getByRole("link", { name: "Activity log" })).toHaveAttribute("aria-current", "page");
    const other = within(nav).getByRole("link", { name: "Stored files" });
    expect(other).not.toHaveAttribute("aria-current");
    expect(other).toHaveAttribute("href", "/stored-files");
  });
});
