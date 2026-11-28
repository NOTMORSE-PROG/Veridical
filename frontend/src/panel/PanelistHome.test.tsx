import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/renderWithProviders";
import { routeFetch } from "../test/routeFetch";
import { PanelistHomePage } from "./PanelistHome";

const HOME = {
  items: [{ group_id: 1, group_name: "Group Alpha", group_title: null, total_checks: 3, checks: [
    { check_run_id: 12, manuscript_original_filename: "alpha.pdf", finished_at: "2026-11-25T00:00:00Z", sheet_state: "not_started" },
    { check_run_id: 11, manuscript_original_filename: "alpha.pdf", finished_at: "2026-11-24T00:00:00Z", sheet_state: "reopened" },
    { check_run_id: 10, manuscript_original_filename: "alpha.pdf", finished_at: "2026-11-23T00:00:00Z", sheet_state: "submitted" },
  ] }],
  total: 1, page: 1, page_size: 200, to_score: 2, submitted: 1,
};

describe("panelist home (V-109, 4.13)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows each manuscript's latest check to score and keeps earlier checks folded under it", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/home": HOME }).fetcher);
    renderWithProviders(<PanelistHomePage />, { route: "/my-sheets" });
    expect(await screen.findByRole("link", { name: "Open score sheet, Group Alpha, check 12" })).toHaveAttribute("href", "/my-sheets/12");
    expect(screen.getByText(/Each manuscript shows its latest check\. That is the one the instructor compares/)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /To score/ })).toHaveTextContent("1");
    expect(screen.queryByRole("link", { name: /check 11/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Earlier checks of Group Alpha (2)" }));
    expect(screen.getByRole("link", { name: "Continue score sheet, Group Alpha, check 11" })).toBeInTheDocument();
    expect(screen.getByText("Reopened by the instructor")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View sheet, Group Alpha, check 10" })).toBeInTheDocument();
    // Each earlier check names its manuscript.
    expect(screen.getByText(/alpha\.pdf, check 11/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Submitted/ }));
    expect(await screen.findByText("No submitted score sheets")).toBeInTheDocument();
  });

  it("explains an empty home without offering anything to do", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/home": { items: [], total: 0, page: 1, page_size: 200, to_score: 0, submitted: 0 } }).fetcher);
    renderWithProviders(<PanelistHomePage />, { route: "/my-sheets" });
    expect(await screen.findByText("Nothing to score yet")).toBeInTheDocument();
    expect(screen.getByText(/The instructor assigns manuscripts to you/)).toBeInTheDocument();
  });

  it("says when the list could not be loaded", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/home": [500, { error: { code: "internal", message: "x" } }] }).fetcher);
    renderWithProviders(<PanelistHomePage />, { route: "/my-sheets" });
    expect(await screen.findByText("Your score sheets could not be loaded")).toBeInTheDocument();
  });
});
