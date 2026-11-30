import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AvatarRow, IconChip, LevelSteps, PassMarkTrack, SegmentToggle, SplitBar } from "./SetupVisuals";
import { ascendingSteps, plainPoints, scalePosition, stepShare } from "./setupVisualMath";

describe("set-up picture arithmetic", () => {
  it("places a mark on the scale of 100 and keeps it inside the scale", () => {
    expect(scalePosition(75)).toBe("75%");
    expect(scalePosition(82.456)).toBe("82.46%");
    expect(scalePosition(-5)).toBe("0%");
    expect(scalePosition(140)).toBe("100%");
    expect(scalePosition(Number.NaN)).toBe("0%");
  });

  it("draws a step as its share of the top level, never below a sliver", () => {
    expect(stepShare(4, 4)).toBe(100);
    expect(stepShare(1, 4)).toBe(25);
    expect(stepShare(0, 4)).toBe(8);
    expect(stepShare(2, 0)).toBe(8);
  });

  it("orders levels lowest first and prints points as the rubric writes them", () => {
    expect(ascendingSteps([{ name: "Met", points: 3 }, { name: "Not met", points: 1 }]).map((step) => step.name)).toEqual(["Not met", "Met"]);
    expect(plainPoints(3)).toBe("3");
    expect(plainPoints(12.8)).toBe("12.8");
  });
});

describe("PassMarkTrack", () => {
  it("draws the tick at the pass mark and says the same in words", () => {
    const { container } = render(<PassMarkTrack passMark={75} text="Pass mark: 75 out of 100 (9 of 12 points)" />);
    const tick = container.querySelector(".signal-vis-track__tick");
    expect(tick).toHaveAttribute("x1", "75%");
    expect(tick).toHaveAttribute("x2", "75%");
    expect(container.querySelector(".signal-vis-track__fill")).toBeNull();
    // The picture is hidden from assistive technology; the sentence is not.
    expect(container.querySelector(".signal-vis-track__scale")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Pass mark: 75 out of 100 (9 of 12 points)")).toBeVisible();
    expect(container.textContent).not.toContain("%");
  });

  it("fills the track to the rating reached when one is given", () => {
    const { container } = render(<PassMarkTrack passMark={80} value={50} text="6 of 12 points" />);
    expect(container.querySelector(".signal-vis-track__fill")).toHaveAttribute("width", "50%");
    expect(container.querySelector(".signal-vis-track__tick")).toHaveAttribute("x1", "80%");
  });
});

describe("LevelSteps", () => {
  it("lists every level lowest first with its points and name as text", () => {
    render(<LevelSteps label="Levels, lowest to highest" levels={[
      { name: "Exemplary", points: 4 }, { name: "Beginning", points: 1 }, { name: "Proficient", points: 3 }, { name: "Developing", points: 2 },
    ]} />);
    const steps = within(screen.getByRole("list", { name: "Levels, lowest to highest" })).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual(["1 point: Beginning", "2 points: Developing", "3 points: Proficient", "4 points: Exemplary"]);
  });

  it("draws each bar as tall as its share of the top level", () => {
    const { container } = render(<LevelSteps label="Scale" levels={[{ name: "Low", points: 1 }, { name: "High", points: 4 }]} />);
    const rises = [...container.querySelectorAll(".signal-vis-steps__rise")];
    expect(rises.map((rise) => rise.getAttribute("height"))).toEqual(["25%", "100%"]);
    expect(rises.map((rise) => rise.getAttribute("y"))).toEqual(["75%", "0%"]);
  });

  it("marks a level with a word, and renders nothing for an empty scale", () => {
    const { container, rerender } = render(<LevelSteps label="Scale" levels={[{ name: "Low", points: 1 }, { name: "High", points: 2 }]} marks={{ High: "Suggested" }} />);
    expect(screen.getByText("Suggested")).toBeVisible();
    rerender(<LevelSteps label="Scale" levels={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SplitBar", () => {
  it("names every part with its count, and leaves a zero part out of the bar only", () => {
    const { container } = render(<SplitBar label="5 criteria by scope" parts={[
      { label: "paper", value: 4, series: "a" }, { label: "presentation", value: 0, series: "c" },
    ]} />);
    const group = screen.getByRole("group", { name: "5 criteria by scope" });
    expect(group).toHaveTextContent(/4 paper.*0 presentation/);
    const blocks = container.querySelectorAll(".signal-vis-split__bar > svg");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toHaveAttribute("width", "100%");
  });

  it("splits the bar by share and keeps an empty track when nothing is counted", () => {
    const { container, rerender } = render(<SplitBar label="Sheets" parts={[
      { label: "submitted", value: 1, series: "a" }, { label: "started", value: 1, series: "b" }, { label: "not started", value: 2, series: "c" },
    ]} />);
    expect([...container.querySelectorAll(".signal-vis-split__bar > svg")].map((block) => block.getAttribute("width"))).toEqual(["25%", "25%", "50%"]);
    rerender(<SplitBar label="Sheets" parts={[{ label: "submitted", value: 0, series: "a" }]} />);
    expect(container.querySelector(".signal-vis-split__empty")).not.toBeNull();
    expect(screen.getByRole("group", { name: "Sheets" })).toHaveTextContent("0 submitted");
  });
});

describe("chips, avatars and the segment toggle", () => {
  it("gives a chip a fuller spoken phrase than its short visible word", () => {
    render(<IconChip icon="eye" label="7 criterion tasks need you">7 need you</IconChip>);
    expect(screen.getByText("7 need you")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("7 criterion tasks need you")).toBeInTheDocument();
  });

  it("shows initials as decoration, counts the rest, and states the number in words", () => {
    const people = ["LR", "RV", "AC", "RP", "MD"].map((initials) => ({ key: initials, initials }));
    const { container } = render(<AvatarRow people={people} label="5 panelists" limit={3} />);
    expect(container.querySelector(".signal-vis-avatars__discs")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelectorAll(".signal-vis-avatar")).toHaveLength(4);
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText("5 panelists")).toBeVisible();
  });

  it("is a group of real radio buttons with their full names", () => {
    const onChange = vi.fn();
    render(<SegmentToggle name="role" label="Role" value="counts" onChange={onChange} options={[
      { value: "counts", label: "Counts", name: "Counts toward readiness" },
      { value: "reported_only", label: "Reported only" },
    ]} />);
    const group = screen.getByRole("radiogroup", { name: "Role" });
    expect(within(group).getByRole("radio", { name: "Counts toward readiness" })).toBeChecked();
    fireEvent.click(within(group).getByRole("radio", { name: "Reported only" }));
    expect(onChange).toHaveBeenCalledWith("reported_only");
  });

  it("cannot be changed while disabled", () => {
    render(<SegmentToggle name="kind" label="Kind" value="a" onChange={() => undefined} disabled options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} />);
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  });
});
