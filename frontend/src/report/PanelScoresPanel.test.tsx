import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PanelSummaryOut } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { PanelScoresPanel } from "./PanelScoresPanel";

const SUMMARY: PanelSummaryOut = {
  assigned: 2, submitted: 1, drafts: 1,
  sections: [
    { position: 0, rubric_id: 4, title: "Capstone Rubric", panel_mean_points: 10.5, max_points: 12, pass_mark: 75, meets_pass_mark_by_panel_mean: null },
    { position: 1, rubric_id: 5, title: "SO Rubric", panel_mean_points: null, max_points: 8, pass_mark: 80, meets_pass_mark_by_panel_mean: null },
  ],
};

describe("Panel scores on the report", () => {
  it("shows the panel mean per rubric against its pass mark, the sheets in, and the comparison link", () => {
    renderWithProviders(<PanelScoresPanel summary={SUMMARY} checkRunId={6} />);
    expect(screen.getByRole("heading", { name: "Panel scores" })).toBeInTheDocument();
    expect(screen.getByText("1 of 2 score sheets submitted")).toBeInTheDocument();
    expect(screen.getByText("Panel mean 10.5 of 12 points")).toBeInTheDocument();
    expect(screen.getByText("Pass mark: 75 out of 100 (9 of 12 points)")).toBeInTheDocument();
    expect(screen.getByText("Stated once every panel member has submitted")).toBeInTheDocument();
    expect(screen.getByText("No score sheet submitted yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the panel comparison" })).toHaveAttribute("href", "/panel/checks/6");
    // Points and a pass mark out of 100, never a percent sign.
    expect(document.body).not.toHaveTextContent("%");
  });

  it("states met or below only once every panel member has submitted", () => {
    renderWithProviders(<PanelScoresPanel checkRunId={6} summary={{ ...SUMMARY, submitted: 2, drafts: 0,
      sections: [{ ...SUMMARY.sections[0], meets_pass_mark_by_panel_mean: false }] }} />);
    expect(screen.getByText("Panel mean is below the pass mark")).toBeInTheDocument();
  });

  it("says a rubric without levels has no points scale instead of 0 of 0", () => {
    renderWithProviders(<PanelScoresPanel checkRunId={6} summary={{ ...SUMMARY,
      sections: [{ position: 0, title: "SO Rubric", panel_mean_points: 0, max_points: 0, pass_mark: 75, meets_pass_mark_by_panel_mean: null }] }} />);
    expect(screen.getByText("No points scale, so the panel has nothing to score")).toBeInTheDocument();
    expect(screen.queryByText(/0 of 0/)).not.toBeInTheDocument();
  });

  it("shows nothing when the group has no panel", () => {
    const { container } = renderWithProviders(<PanelScoresPanel summary={null} checkRunId={6} />);
    expect(container).toBeEmptyDOMElement();
  });
});
