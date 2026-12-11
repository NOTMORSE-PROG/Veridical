import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProcessSteps, processPosition, type ProcessFacts } from "../domain/processSteps";
import { ProcessStepper } from "./ProcessStepper";

function facts(overrides: Partial<ProcessFacts> = {}): ProcessFacts {
  return {
    rubric: { confirmed: true, href: "/rubric" },
    manuscript: { state: "ready", href: "/dashboard" },
    check: { status: "done", href: "/checks/12" },
    review: { pendingCriteria: 2, openFindings: 3, href: "/report/12/document" },
    panel: null,
    result: { decision: null, href: "/report/12/document?view=decision&step=decision&pane=review" },
    ...overrides,
  };
}

function states(input: ProcessFacts) {
  return buildProcessSteps(input).map((step) => `${step.id}:${step.state}`);
}

afterEach(() => vi.unstubAllGlobals());

describe("process steps from data", () => {
  it("makes the earliest unfinished step current and the rest waiting", () => {
    expect(states(facts())).toEqual([
      "rubrics:done", "manuscript:done", "check:done", "review:done", "panel:current", "result:waiting",
    ]);
  });

  it("has exactly one current step until every step is done or not needed", () => {
    const steps = buildProcessSteps(facts());
    expect(steps.filter((step) => step.state === "current")).toHaveLength(1);
    const finished = buildProcessSteps(facts({ result: { decision: "approved" } }));
    expect(finished.filter((step) => step.state === "current")).toHaveLength(0);
    expect(finished.find((step) => step.id === "result")?.status).toBe("Approved for defense");
  });

  it("starts at Rubrics and words what it needs", () => {
    const none = buildProcessSteps(facts({ rubric: { confirmed: false }, manuscript: { state: "none" }, check: { status: null } }));
    expect(none[0]).toMatchObject({ state: "current", status: "Upload a rubric" });
    const uploaded = buildProcessSteps(facts({ rubric: { confirmed: false, uploaded: true }, manuscript: { state: "none" }, check: { status: null } }));
    expect(uploaded[0].status).toBe("Confirm the criteria");
  });

  it.each([
    ["none", undefined, "Add a manuscript", false],
    ["preparing", undefined, "Preparing the file", false],
    ["failed", undefined, "Could not prepare the file", true],
    ["ready", false, "Confirm the group", false],
  ] as const)("words the manuscript step for %s", (state, groupConfirmed, status, problem) => {
    const step = buildProcessSteps(facts({ manuscript: { state, groupConfirmed }, check: { status: null } }))[1];
    expect(step.state).toBe("current");
    expect(step.status).toBe(status);
    expect(Boolean(step.problem)).toBe(problem);
  });

  it.each([
    [null, "Start a check", false], ["queued", "Queued", false], ["semantic", "Running", false],
    ["failed", "Check stopped", true], ["cancelled", "Cancelled", false],
  ] as const)("words the check step for %s", (status, line, problem) => {
    const step = buildProcessSteps(facts({ check: { status } }))[2];
    expect(step).toMatchObject({ state: "current", status: line });
    expect(Boolean(step.problem)).toBe(problem);
  });

  it("finishes the Review step with the check, whatever criteria or findings are left", () => {
    expect(buildProcessSteps(facts())[3]).toMatchObject({ state: "done", status: "Done" });
    expect(buildProcessSteps(facts({ review: { pendingCriteria: undefined, openFindings: undefined } }))[3].state).toBe("done");
  });

  it("asks for a panel, without a link, when no panelist is assigned", () => {
    const panel = buildProcessSteps(facts())[4];
    expect(panel).toMatchObject({ state: "current", status: "Assign a panel", brief: "no panel yet" });
    expect(panel.href).toBeUndefined();
  });

  it("counts submitted sheets when panelists are assigned", () => {
    const steps = buildProcessSteps(facts({
      panel: { assigned: 3, submitted: 2, href: "/panel/checks/12" },
    }));
    expect(steps[4]).toMatchObject({ state: "current", status: "Waiting for sheets (2 of 3 in)", brief: "2 of 3 in", href: "/panel/checks/12" });
    expect(steps[5].state).toBe("waiting");
  });

  it("makes Result current with its instruction once every sheet is in", () => {
    const steps = buildProcessSteps(facts({ panel: { assigned: 2, submitted: 2, href: "/panel/checks/12" } }));
    expect(steps[5]).toMatchObject({ state: "current", status: "The chair records the result" });
  });

  it("names the last step as the position when everything is done", () => {
    const steps = buildProcessSteps(facts({ result: { decision: "returned" } }));
    expect(processPosition(steps)).toMatchObject({ index: 6 });
  });
});

function renderStepper(density: "full" | "inline" | "labels" | "compact", input = facts()) {
  return render(<MemoryRouter><ProcessStepper steps={buildProcessSteps(input)} density={density} /></MemoryRouter>);
}

describe("ProcessStepper", () => {
  it("is a named landmark with one ordered step per stage and the current one marked", () => {
    renderStepper("full");
    const nav = screen.getByRole("navigation", { name: "Process for this manuscript" });
    const items = within(nav).getAllByRole("listitem");
    expect(items).toHaveLength(6);
    expect(items.filter((item) => item.getAttribute("aria-current") === "step")).toHaveLength(1);
    expect(items[4]).toHaveAttribute("aria-current", "step");
  });

  it("names each step by position, label and state in words", () => {
    renderStepper("full");
    expect(screen.getByRole("link", { name: "Step 1 of 6, Rubrics, Done" })).toHaveAttribute("href", "/rubric");
    expect(screen.getByRole("link", { name: "Step 4 of 6, Review, Done" })).toHaveAttribute("href", "/report/12/document");
    expect(screen.getByRole("link", { name: "Step 6 of 6, Result, Waiting" })).toBeInTheDocument();
  });

  it("draws each state with its own marker shape, not colour alone", () => {
    renderStepper("full");
    const items = screen.getAllByRole("listitem");
    const marker = (index: number) => items[index].querySelector(".signal-process-stepper__marker")!;
    expect(marker(0).querySelector("svg")).not.toBeNull();
    expect(marker(4)).toHaveTextContent("5");
    expect(marker(5)).toHaveTextContent("6");
    expect(marker(3).querySelector("svg")).not.toBeNull();
    expect(items.map((item) => item.getAttribute("data-state"))).toEqual(["done", "done", "done", "done", "current", "waiting"]);
  });

  it("renders a step with no destination as text, never as a broken link", () => {
    renderStepper("full");
    const panel = screen.getAllByRole("listitem")[4];
    expect(within(panel).queryByRole("link")).toBeNull();
    expect(panel).toHaveTextContent("Panel");
    expect(panel).toHaveTextContent("Assign a panel");
  });

  it("keeps the Panel count beside the label in the compact header row", () => {
    renderStepper("inline", facts({ panel: { assigned: 3, submitted: 2, href: "/panel/checks/12" } }));
    const panel = screen.getAllByRole("listitem")[4];
    expect(panel).toHaveTextContent("Panel (2 of 3 in)");
  });

  it("flags a stopped check in words with a warning mark", () => {
    renderStepper("full", facts({ check: { status: "failed", href: "/checks/12" } }));
    const check = screen.getAllByRole("listitem")[2];
    expect(check).toHaveAttribute("data-problem", "true");
    expect(check).toHaveTextContent("Check stopped");
  });

  it("speaks the state in the labels density, where no status line is drawn", () => {
    renderStepper("labels", facts({ panel: { assigned: 3, submitted: 1, href: "/panel/checks/12" } }));
    expect(screen.getByRole("link", { name: "Step 2 of 6, Manuscript, Done" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Step 5 of 6, Panel, current" })).toBeInTheDocument();
    expect(screen.queryByText("Waiting for sheets (1 of 3 in)")).not.toBeInTheDocument();
  });

  it("states the current step's need after the inline row", () => {
    renderStepper("inline");
    expect(screen.getByRole("navigation", { name: "Process for this manuscript" })).toHaveTextContent("Step 5 of 6: Assign a panel");
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });

  it("collapses the inline row to one button in a narrower window and opens the full list from it", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 1199px)", media: query, addEventListener: () => {}, removeEventListener: () => {},
    }));
    renderStepper("inline");
    const toggle = screen.getByRole("button", { name: "Step 5 of 6: Panel" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listitem")).toBeNull();
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByRole("link", { name: "Step 4 of 6, Review, Done" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it("carries the meaning of the compact density in text and hides its track", () => {
    const { container } = renderStepper("compact");
    expect(screen.getByText("Step 5 of 6: Panel")).toBeInTheDocument();
    const track = container.querySelector(".signal-process-stepper__track")!;
    expect(track).toHaveAttribute("aria-hidden", "true");
    expect(track.children).toHaveLength(6);
  });
});
