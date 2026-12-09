import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EscalatedItemOut } from "../api/types";
import { renderWithReviewProviders as renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { SignalEscalatedPanel } from "./SignalReviewSections";

function record(patch: Partial<EscalatedItemOut> = {}): EscalatedItemOut {
  return {
    check_result_id: 8, criterion_id: 3, criterion_text: "Custom requirement needing review",
    weight: 1, agreement: null, votes: ["Proficient", null], ai_majority_verdict: null,
    reason: null, reasoning: "The actual recorded explanation.", evidence: [],
    review_reason: "low_confidence", unverified_evidence: null, ...patch,
  };
}

async function show(item: EscalatedItemOut) {
  vi.stubGlobal("fetch", stubFetchByPath({ "/check-runs/5/escalated": [item] }));
  renderWithProviders(<SignalEscalatedPanel checkRunId={5} />, { route: `/report/5/document?view=decision&pane=review&criterion=${item.criterion_id}` });
  await screen.findByRole("heading", { name: item.criterion_text });
}

describe("criteria list in the review", () => {
  it("shows each waiting criterion with a state chip, one level chip and a count of quoted passages", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/check-runs/5/escalated": [record({
      evidence: [{ quote: "A quoted passage.", anchor: "page 3" }],
      levels: [{ level: 2, name: "Proficient", descriptor: "", points: 2 }, { level: 1, name: "Beginning", descriptor: "", points: 1 }],
    })] }));
    renderWithProviders(<SignalEscalatedPanel checkRunId={5} />, { route: "/report/5/document?view=decision&pane=review" });
    const row = (await screen.findByRole("heading", { name: "Custom requirement needing review" })).closest("article")!;
    expect(within(row).getByText("Needs your judgment").closest(".signal-status-chip")!.querySelector("svg")).not.toBeNull();
    // No level is recorded, so the row says so in one chip; the scale is not drawn in the list.
    expect(within(row).getByText("No level yet")).toBeVisible();
    expect(row.querySelector(".signal-rv-steps")).toBeNull();
    expect(within(row).getByText("1 quoted passage")).toBeVisible();
    // The longer note on what a recorded passage shows is behind its own toggle.
    const note = screen.getByRole("button", { name: "What a recorded passage shows" });
    expect(note).toHaveAttribute("aria-expanded", "false");
  });

  it("draws the whole scale, lowest level first and none marked, only in the opened criterion", async () => {
    await show(record({ levels: [{ level: 2, name: "BEGINNER 2", descriptor: "", points: 2 }, { level: 1, name: "BEGINNER 1", descriptor: "", points: 1 }] }));
    const steps = document.querySelector(".signal-rv-opened-scale")!;
    // Names are printed as the rubric gives them, numbers and capitals included.
    expect(Array.from(steps.querySelectorAll(".signal-rv-steps__name")).map((node) => node.textContent)).toEqual(["BEGINNER 1", "BEGINNER 2"]);
    expect(steps.querySelector("[data-current='true']")).toBeNull();
    expect(within(steps as HTMLElement).getByText("2 levels: BEGINNER 1, BEGINNER 2")).toBeInTheDocument();
  });
});

describe("instructor assessment interpretation", () => {
  it("does not offer acceptance when an explicit support code lacks the optional withholding boolean", async () => {
    await show(record({ review_reason: "support_incomplete", ai_majority_verdict: "pass" }));
    expect(screen.getByText("The separate evidence review did not finish.")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Show the grading passes/ }));
    expect(screen.getByText("The separate evidence review did not finish.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Accept the suggest/ })).not.toBeInTheDocument();
  });
  it("does not turn one suggestion and one missing answer into disagreement", async () => {
    await show(record());
    expect(screen.getByText("Needs your judgment")).toBeVisible();
    expect(screen.queryByText(/Split vote:/)).not.toBeInTheDocument();
    expect(screen.getByText("The actual recorded explanation.")).toBeVisible();
  });

  it("states missing explanation and located evidence even without a tentative majority", async () => {
    await show(record({ votes: [null, null], reasoning: " \n\t " }));
    expect(screen.getByText("No located source passage or assessment explanation is available. Review the manuscript before grading.")).toBeVisible();
    expect(screen.queryByText(/No valid verdict|No AI assessment was recorded/)).not.toBeInTheDocument();
  });

  it("retains unverified text and visible source qualification without claiming no text was recorded", async () => {
    await show(record({ reasoning: null, evidence: [], unverified_evidence: ["A retained but unverified source claim."] }));
    expect(screen.getByText(/A retained but unverified source claim/)).toBeVisible();
    expect(screen.getByText("No located source passage or assessment explanation is available. Review the manuscript before grading.")).toBeVisible();
    const choice = screen.getByRole("button", { name: "Meets criterion" });
    expect(choice).toHaveAccessibleDescription(/A recorded location does not establish support for a grade/);
    expect(screen.getByText("A recorded location does not establish support for a grade.")).toBeVisible();
  });

  it("keeps independent source and grade limitations visible when support is also incomplete", async () => {
    await show(record({
      support_withheld: true, support_status: "incomplete", review_reason: "support_incomplete",
      injection_suspected: true, injection_matched_snippet: null, verdict_unrecognized: true,
    }));
    expect(screen.getByText("Text that may be directed at automated grading needs review.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Show the grading passes/ }));
    expect(screen.getByText("The separate evidence review did not finish.")).toBeVisible();
    expect(screen.getByText("Text that may be directed at automated grading needs review.")).toBeVisible();
    expect(screen.getByText("The recorded suggestion is not a recognized grade for this criterion.")).toBeVisible();
    const choice = screen.getByRole("button", { name: "Meets criterion" });
    expect(choice).toHaveAccessibleDescription(/separate evidence review did not finish/);
    expect(choice).toHaveAccessibleDescription(/automated grading needs review/);
    expect(choice).toHaveAccessibleDescription(/not a recognized grade/);
  });

  it("retains unmapped essential reasons and their action association", async () => {
    const reason = "The recorded source region could not be used; inspect the full manuscript.";
    await show(record({ reason }));
    expect(screen.getByText(reason)).toBeVisible();
    expect(screen.getByRole("button", { name: "Meets criterion" })).toHaveAccessibleDescription(new RegExp(reason));
  });

  it("makes raw result entries optional without attaching them to grading controls", async () => {
    await show(record());
    const toggle = screen.getByRole("button", { name: /Show the grading passes/ });
    const choice = screen.getByRole("button", { name: "Meets criterion" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const entries = screen.getByRole("list", { name: "Automatic grading passes" });
    expect(within(entries).getByText("Proficient")).toBeVisible();
    expect(within(entries).getByText("No grade was recorded for this pass.")).toBeVisible();
    expect(choice).not.toHaveAccessibleDescription(/Pass 1|No grade was recorded for this pass/);
    fireEvent.click(screen.getByRole("button", { name: /Hide the grading passes/ }));
    expect(entries).not.toBeVisible();
    expect(choice).not.toHaveAccessibleDescription(/Pass 1|No grade was recorded for this pass/);
  });
});


describe("short consequential action descriptions", () => {
  it("keeps rejected quotes and prompt-directed text visible without repeating their content on every choice", async () => {
    const rejected = "A rejected quotation that is not a verified manuscript location.";
    const directed = "A lengthy instruction aimed at a grading system.";
    await show(record({ injection_suspected: true, injection_matched_snippet: directed,
      unverified_evidence: [rejected], reason: "The source still needs direct inspection." }));
    const action = screen.getByRole("button", { name: "Meets criterion" });
    expect(action).toHaveAccessibleDescription(/Could not verify against the source/);
    expect(action).toHaveAccessibleDescription(/Text addressed at an automated grader/);
    expect(action).not.toHaveAccessibleDescription(new RegExp(rejected));
    expect(action).not.toHaveAccessibleDescription(new RegExp(directed));
    expect(screen.getByText(new RegExp(rejected))).toBeVisible();
    expect(screen.getByText(new RegExp(directed))).toBeVisible();
    expect(screen.queryByRole("link", { name: /Open in manuscript/ })).not.toBeInTheDocument();
  });
  it("puts the complete recorded explanation above the full-width source packet", async () => {
    await show(record({ reasoning: "An explanation must remain inspectable.", evidence: [{quote: "Actual recorded source.", anchor: "paragraph 2"}] }));
    const passage = screen.getByText(/Actual recorded source/);
    const explanation = screen.getByText("An explanation must remain inspectable.");
      expect(explanation.compareDocumentPosition(passage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(explanation).toBeVisible();
  });
});
