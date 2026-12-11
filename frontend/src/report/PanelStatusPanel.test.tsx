import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportOut } from "../api/types";
import { renderWithReviewProviders as renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { PANEL_STATUS_COPY } from "../domain/panelStatus";
import { PanelStatusPanel } from "./PanelStatusPanel";

const RECORD = { decision: "approved", note: "Well done.", recorded_by_name: "Dr. Reyes", recorded_by_role: "panel_chair", recorded_at: "2026-12-02T08:00:00Z", missing_sheets: ["Prof. Cruz"] };
const member = (id: number, name: string, state: string, chair = false) => ({ panelist_id: id, sheet_id: id, display_name: name, state, is_chair: chair, on_panel: true });

function report(patch: Record<string, unknown> = {}): ReportOut {
  return { check_run_id: 5, status: "conditionally_ready", panel_assigned: 3, panel_submitted: 1, system_reading_note: null, results: [], ...patch } as unknown as ReportOut;
}

function show(rep: ReportOut, comparison: unknown) {
  vi.stubGlobal("fetch", stubFetchByPath({ "/check-runs/5/panel": comparison }));
  renderWithProviders(<PanelStatusPanel report={rep} />, { route: "/report/5" });
}

afterEach(() => vi.unstubAllGlobals());

describe("PanelStatusPanel", () => {
  it("points at the panel page when nobody is assigned", async () => {
    show(report({ panel_assigned: 0, panel_submitted: 0 }), { panelists: [], chair: null });
    expect(await screen.findByText("Assign a panel")).toBeVisible();
    expect(screen.getByRole("link", { name: /panel/i })).toHaveAttribute("href", "/panel");
  });

  it("asks for a chair when the panel has none", async () => {
    show(report(), { panelists: [member(1, "Ana", "submitted"), member(2, "Ben", "draft")], chair: null });
    expect(await screen.findByText("Name a chair")).toBeVisible();
  });

  it("lists each panelist with their sheet and marks the chair, while sheets are missing", async () => {
    show(report(), { panelists: [member(1, "Ana", "submitted", true), member(2, "Ben", "draft"), member(3, "Cy", "not_started")], chair: { display_name: "Ana", deactivated: false } });
    expect(await screen.findByText("Waiting for 2 sheets")).toBeVisible();
    expect(await screen.findByText(/Ana.*chair.*submitted/i)).toBeVisible();
    expect(screen.getByText(/Cy: not started/i)).toBeVisible();
  });

  it("waits for the chair once every sheet is in, with no judging control", async () => {
    show(report({ panel_submitted: 3 }), { panelists: [member(1, "Ana", "submitted", true)], chair: { display_name: "Ana", deactivated: false } });
    expect(await screen.findByText("Waiting for the chair")).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the recorded result with who recorded it and the sheets that were missing, and the system reading as a suggestion", async () => {
    show(report({ result_record: RECORD, decision: "approved", system_reading_note: "The band is the system's reading." }), { panelists: [], chair: { display_name: "Dr. Reyes", deactivated: false } });
    const record = (await screen.findByRole("region", { name: PANEL_STATUS_COPY.resultHeading }));
    expect(within(record).getByText(/Recorded by Dr\. Reyes \(panel chair\)/)).toBeVisible();
    expect(within(record).getByText("Prof. Cruz", { exact: false })).toBeVisible();
    expect(within(record).getByText("Well done.")).toBeVisible();
    expect(screen.getByText("The band is the system's reading.")).toBeVisible();
    expect(screen.getAllByText("Approved for defense").length).toBeGreaterThan(0);
  });
});
