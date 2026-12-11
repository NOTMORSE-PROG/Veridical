import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/renderWithProviders";
import { routeFetch } from "../test/routeFetch";
import { PanelistHomePage } from "./PanelistHome";

const HOME = {
  items: [{ group_id: 1, group_name: "Group Alpha", group_title: "Alpha: Barangay Records", total_checks: 3, is_chair: false, chair: null, checks: [
    { check_run_id: 12, manuscript_original_filename: "alpha.pdf", finished_at: "2026-11-25T00:00:00Z", sheet_state: "not_started", result_recorded: false },
    { check_run_id: 11, manuscript_original_filename: "alpha.pdf", finished_at: "2026-11-24T00:00:00Z", sheet_state: "reopened", result_recorded: false },
    { check_run_id: 10, manuscript_original_filename: "alpha.pdf", finished_at: "2026-11-23T00:00:00Z", sheet_state: "submitted", result_recorded: false },
  ] }],
  total: 1, page: 1, page_size: 200, to_score: 2, submitted: 1,
};

function group(id: number, name: string, over: Record<string, unknown> = {}, check: Record<string, unknown> = {}) {
  return {
    group_id: id, group_name: name, group_title: `${name} title`, total_checks: 1, is_chair: false, chair: null,
    checks: [{ check_run_id: 20 + id, manuscript_original_filename: `${name}.pdf`, finished_at: "2026-11-25T00:00:00Z", sheet_state: "not_started", result_recorded: false, ...check }],
    ...over,
  };
}

function renderHome(items: unknown[]) {
  vi.stubGlobal("fetch", routeFetch({ "/panel/home": { items, total: items.length, page: 1, page_size: 200, to_score: 0, submitted: 0 } }).fetcher);
  renderWithProviders(<PanelistHomePage />, { route: "/my-sheets" });
}

describe("panelist home: My manuscripts (V-116)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("draws one card per manuscript with its title, group, sheet state and one action", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/home": HOME }).fetcher);
    renderWithProviders(<PanelistHomePage />, { route: "/my-sheets" });
    expect(await screen.findByRole("heading", { level: 1, name: "My manuscripts" })).toBeInTheDocument();
    const card = (await screen.findByRole("article", { name: "Alpha: Barangay Records, Group Alpha" }));
    expect(within(card).getByText("Not started")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Start scoring, Group Alpha, check 12" })).toHaveAttribute("href", "/my-sheets/12");
    // The latest check only: the earlier two stay folded under it.
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: /check 11/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Earlier checks of Group Alpha (2)" }));
    expect(screen.getByRole("link", { name: "Continue scoring, Group Alpha, check 11" })).toBeInTheDocument();
    expect(screen.getByText("Reopened")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open manuscript, Group Alpha, check 10" })).toBeInTheDocument();
    expect(screen.getByText(/alpha\.pdf, check 11/)).toBeInTheDocument();
  });

  it("says Started for a draft and Submitted for a sheet that is in, and puts the work still to do first", async () => {
    renderHome([group(1, "Group Beta", {}, { sheet_state: "submitted" }), group(2, "Group Gamma", {}, { sheet_state: "draft" })]);
    const cards = await screen.findAllByRole("article");
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Group Gamma title, Group Gamma", "Group Beta title, Group Beta"]);
    expect(within(cards[0]).getByText("Started")).toBeInTheDocument();
    expect(within(cards[0]).getByRole("link", { name: /Continue scoring/ })).toBeInTheDocument();
    expect(within(cards[1]).getByText("Submitted")).toBeInTheDocument();
  });

  it("shows no chair chip to a panelist who is not the chair", async () => {
    renderHome([group(1, "Group Beta", { is_chair: false, chair: { panelist_id: 3, display_name: "Prof. Reyes", is_you: false, deactivated: false } })]);
    const card = await screen.findByRole("article");
    expect(within(card).queryByText("Chair")).not.toBeInTheDocument();
    expect(within(card).queryByText(/Result/)).not.toBeInTheDocument();
  });

  it("marks the chair and the result state, and leads the chair to Record the result once their sheet is in", async () => {
    renderHome([
      group(1, "Group Beta", { is_chair: true }, { sheet_state: "submitted", result_recorded: false }),
      group(2, "Group Gamma", { is_chair: true }, { sheet_state: "submitted", result_recorded: true }),
      group(3, "Group Delta", { is_chair: true }, { sheet_state: "draft" }),
    ]);
    const cards = await screen.findAllByRole("article");
    const beta = cards.find((card) => card.getAttribute("aria-label")?.includes("Group Beta"))!;
    expect(within(beta).getByText("Chair")).toBeInTheDocument();
    expect(within(beta).getByText("Result not recorded")).toBeInTheDocument();
    expect(within(beta).getByRole("link", { name: "Record the result, Group Beta, check 21" })).toHaveAttribute("href", "/my-sheets/21?tab=result");
    const gamma = cards.find((card) => card.getAttribute("aria-label")?.includes("Group Gamma"))!;
    expect(within(gamma).getByText("Result recorded")).toBeInTheDocument();
    expect(within(gamma).getByRole("link", { name: "Open manuscript, Group Gamma, check 22" })).toHaveAttribute("href", "/my-sheets/22");
    const delta = cards.find((card) => card.getAttribute("aria-label")?.includes("Group Delta"))!;
    expect(within(delta).getByRole("link", { name: "Continue scoring, Group Delta, check 23" })).toHaveAttribute("href", "/my-sheets/23");
  });

  it("shows the recorded result to a panelist who never submitted, with nothing left to score", async () => {
    renderHome([group(1, "Group Beta", {}, { sheet_state: "not_started", result_recorded: true })]);
    const card = await screen.findByRole("article");
    expect(within(card).getByText("Result recorded")).toBeInTheDocument();
    expect(within(card).getByText("Not submitted")).toBeInTheDocument();
    expect(within(card).queryByText("Not started")).not.toBeInTheDocument();
    expect(within(card).getByRole("link", { name: /Open manuscript/ })).toBeInTheDocument();
    expect(within(card).queryByRole("link", { name: /Start scoring/ })).not.toBeInTheDocument();
  });

  it("shows the bucket of ungrouped manuscripts as No group", async () => {
    renderHome([group(1, "Ungrouped", { group_title: null })]);
    expect(await screen.findByText("No group")).toBeInTheDocument();
    expect(screen.queryByText("Ungrouped")).not.toBeInTheDocument();
  });

  it("falls back to the file name when the group has no title", async () => {
    renderHome([group(1, "Group Beta", { group_title: null })]);
    expect(await screen.findByRole("heading", { level: 2, name: "Group Beta.pdf" })).toBeInTheDocument();
  });

  it("explains an empty home without offering anything to do", async () => {
    renderHome([]);
    expect(await screen.findByText("Nothing assigned yet")).toBeInTheDocument();
    expect(screen.getByText(/The instructor assigns manuscripts to you/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /scoring/ })).not.toBeInTheDocument();
  });

  it("says when the list could not be loaded", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/home": [500, { error: { code: "internal", message: "x" } }] }).fetcher);
    renderWithProviders(<PanelistHomePage />, { route: "/my-sheets" });
    expect(await screen.findByText("Your manuscripts could not be loaded")).toBeInTheDocument();
  });
});
