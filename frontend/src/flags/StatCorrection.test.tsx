import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FlagOut, StatCorrectionOut, StatValueField, StatValuesOut } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { StatCorrectionSection } from "./StatCorrection";

function field(key: string, label: string, value: number, extra: Partial<StatValueField> = {}): StatValueField {
  return { key, label, value, value_type: "number", minimum: -1e9, maximum: 1e9, ...extra };
}

const STAT: StatValuesOut = {
  kind: "grimmer_inconsistent",
  correction_count: 0,
  latest_correction: null,
  fields: [
    field("n", "Sample size (n)", 28, { value_type: "integer", minimum: 1, maximum: 1e9 }),
    field("mean", "Mean", 3.47),
    field("mean_precision", "Decimal places printed for the mean", 2, { value_type: "integer", minimum: 0, maximum: 6 }),
    field("sd", "Standard deviation (SD)", 0.61, { minimum: 0 }),
    field("sd_precision", "Decimal places printed for the standard deviation", 2, { value_type: "integer", minimum: 0, maximum: 6 }),
  ],
};

const P_STAT: StatValuesOut = {
  kind: "p_value_mismatch",
  correction_count: 0,
  latest_correction: null,
  fields: [
    field("test_value", "Test statistic", 2.1),
    field("test_value_precision", "Decimal places printed for the test statistic", 2, { value_type: "integer", minimum: 0, maximum: 6 }),
    field("df1", "Degrees of freedom (first)", 27, { minimum: 0, exclusive_minimum: true }),
    field("p_value", "Reported p-value", 0.05, { minimum: 0, maximum: 1 }),
    field("p_value_precision", "Decimal places printed for the p-value", 3, { value_type: "integer", minimum: 0, maximum: 6 }),
  ],
};

function makeFlag(overrides: Partial<FlagOut> = {}): FlagOut {
  return {
    assessment_revision: 4,
    id: 7,
    check_result_id: 9,
    check_run_id: 20,
    manuscript_group_label: "Group Alpha",
    check_kind: "statistical_forensics",
    criterion_text: null,
    severity: "high",
    confidence: null,
    evidence_excerpt: "n = 28, M = 3.47, SD = 0.61",
    page_anchor: "page 12",
    annotation: null,
    overridden: false,
    override_reason: null,
    ai_verdict_summary: "grimmer_inconsistent",
    ai_reasoning: null,
    llm_mode: "real",
    is_passage_level: false,
    evidence_unavailable: false,
    citation_source_key: null,
    confirmed_citation_source: false,
    stat_values: STAT,
    ...overrides,
  } as FlagOut;
}

const REPORT = { check_run_id: 20, assessment_revision: 4, decision: null };

function correction(result: StatCorrectionOut["result"], values: Record<string, number>): StatCorrectionOut {
  return { id: 31, values, result, note: null, created_at: "2026-11-28T03:00:00Z" };
}

type Responder = (body: Record<string, unknown>) => Response;

function stub({ flag = makeFlag(), report = REPORT, onCorrect }: { flag?: FlagOut; report?: unknown; onCorrect?: Responder } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString(), "http://localhost");
    if (url.pathname === "/flags/7/correct-values" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (onCorrect) return onCorrect(body);
      return new Response("{}", { status: 500 });
    }
    if (url.pathname === "/flags/7") return new Response(JSON.stringify(flag), { status: 200 });
    if (url.pathname === "/check-runs/20/report") return new Response(JSON.stringify(report), { status: 200 });
    return new Response(JSON.stringify({ error: { code: "internal", message: "no handler" } }), { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function success(flag: FlagOut, latest: StatCorrectionOut, extra: Partial<FlagOut> = {}): Responder {
  return () => new Response(JSON.stringify({
    ...flag,
    ...extra,
    assessment_revision: 5,
    stat_values: { ...(flag.stat_values as StatValuesOut), correction_count: 1, latest_correction: latest },
    report: { ...REPORT, assessment_revision: 5 },
  }), { status: 200 });
}

function postedBodies(fetchMock: ReturnType<typeof stub>) {
  return fetchMock.mock.calls
    .filter(([input, init]) => new URL(input.toString(), "http://localhost").pathname === "/flags/7/correct-values" && init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
}

async function openForm(flag = makeFlag()) {
  renderWithProviders(<StatCorrectionSection flag={flag} />, { authInstructorId: 1 });
  fireEvent.click(await screen.findByRole("button", { name: "Correct the values read from the manuscript" }));
  return screen.getByRole("dialog", { name: "Check the values" });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("statistics correction", () => {
  it("shows nothing for a finding without correctable values", () => {
    stub();
    renderWithProviders(<StatCorrectionSection flag={makeFlag({ stat_values: null })} />, { authInstructorId: 1 });
    expect(screen.queryByText("Check the values")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Correct the values/ })).not.toBeInTheDocument();
  });

  it("lists every value with its label and reading, decimal places hidden", async () => {
    stub();
    const dialog = await openForm();
    const rows = within(dialog).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Sample size (n)28"),
      expect.stringContaining("Mean3.47"),
      expect.stringContaining("Standard deviation (SD)0.61"),
    ]);
    expect(within(dialog).getByRole("textbox", { name: "Correction for Mean" })).toHaveAttribute("inputmode", "decimal");
    expect(within(dialog).queryByText(/Decimal places printed/)).not.toBeInTheDocument();
    expect(within(dialog).getByText("From 0 to 1000000000")).toBeInTheDocument();
  });

  it("keeps the recheck disabled until a value differs, and says why", async () => {
    stub();
    const dialog = await openForm();
    const recheck = within(dialog).getByRole("button", { name: "Recheck with these values" });
    expect(recheck).toBeDisabled();
    expect(recheck).toHaveAccessibleDescription("Enter at least one corrected value.");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" }), { target: { value: "82" } });
    expect(recheck).toBeEnabled();
  });

  it("refuses a value that is not usable before sending anything", async () => {
    const fetchMock = stub();
    const dialog = await openForm();
    const n = within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" });
    fireEvent.change(n, { target: { value: "28.5" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter a whole number for sample size.");
    expect(n).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(n, { target: { value: "abc" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Enter a number.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    expect(postedBodies(fetchMock)).toHaveLength(0);
  });

  it("sends the full value set with decimal places taken from what was typed", async () => {
    const flag = makeFlag();
    const fetchMock = stub({
      onCorrect: success(flag, correction({ state: "consistent", kind: null, summary: "82 can produce a mean of 3.470.", arithmetic: {}, set_aside: true },
        { n: 82, mean: 3.47, mean_precision: 3, sd: 0.61, sd_precision: 2 })),
    });
    const dialog = await openForm(flag);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" }), { target: { value: "82" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Mean" }), { target: { value: "3.470" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Note (optional)" }), { target: { value: "Table 4 says 82." } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    await waitFor(() => expect(postedBodies(fetchMock)).toHaveLength(1));
    expect(postedBodies(fetchMock)[0]).toEqual({
      expected_revision: 4,
      values: { n: 82, mean: 3.47, mean_precision: 3, sd: 0.61, sd_precision: 2 },
      note: "Table 4 says 82.",
    });
  });

  it("derives the p value's decimal places from a trailing zero", async () => {
    const flag = makeFlag({ stat_values: P_STAT, ai_verdict_summary: "p_value_mismatch" });
    const fetchMock = stub({
      flag,
      onCorrect: success(flag, correction({ state: "not_rechecked", kind: "p_value_mismatch", summary: "", arithmetic: {} },
        { test_value: 2.1, test_value_precision: 2, df1: 27, p_value: 0.05, p_value_precision: 2 })),
    });
    const dialog = await openForm(flag);
    expect(within(dialog).getByRole("row", { name: /Reported p-value 0\.050/ })).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Reported p-value" }), { target: { value: "1.5" } });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("A p value is between 0 and 1.");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Reported p-value" }), { target: { value: "0.05" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    await waitFor(() => expect(postedBodies(fetchMock)).toHaveLength(1));
    expect(postedBodies(fetchMock)[0].values).toEqual({ test_value: 2.1, test_value_precision: 2, df1: 27, p_value: 0.05, p_value_precision: 2 });
    expect(await within(dialog).findByText("Could not recheck")).toBeInTheDocument();
    expect(within(dialog).getByText("These values are not enough to recalculate.")).toBeInTheDocument();
  });

  it("shows original, corrected and the outcome after a consistent recheck that set the finding aside", async () => {
    const flag = makeFlag();
    stub({
      onCorrect: success(flag, correction({ state: "consistent", kind: null, summary: "With the corrected values, 82 can produce the mean.", arithmetic: {}, set_aside: true },
        { n: 82, mean: 3.47, mean_precision: 2, sd: 0.61, sd_precision: 2 }), { overridden: true }),
    });
    const dialog = await openForm(flag);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" }), { target: { value: "82" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    const result = (await within(dialog).findByRole("heading", { name: "Recheck result" })).closest("section")!;
    expect(within(result).getByText("Consistent")).toBeInTheDocument();
    expect(within(result).getByText("The corrected values agree with each other.")).toBeInTheDocument();
    expect(within(result).getByText("Sample size (n) 28, Mean 3.47, Standard deviation (SD) 0.61")).toBeInTheDocument();
    expect(within(result).getByText("Sample size (n) 82, Mean 3.47, Standard deviation (SD) 0.61")).toBeInTheDocument();
    expect(within(result).getByRole("status")).toHaveTextContent("The finding was set aside because the corrected values agree.");
  });

  it("keeps a still inconsistent finding open and shows the severity note", async () => {
    const flag = makeFlag();
    stub({
      onCorrect: success(flag, correction({
        state: "still_inconsistent", kind: "grim_inconsistent", summary: "", arithmetic: {},
        severity_note: "Readiness still counts this finding at its original severity, which is not recalculated after a correction.",
      }, { n: 30, mean: 3.47, mean_precision: 2, sd: 0.61, sd_precision: 2 })),
    });
    const dialog = await openForm(flag);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" }), { target: { value: "30" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    expect(await within(dialog).findByText("Still a possible inconsistency")).toBeInTheDocument();
    expect(within(dialog).getByText(/not recalculated after a correction/)).toBeInTheDocument();
    expect(within(dialog).getByText("The finding stays open. Its usual actions are below.")).toBeInTheDocument();
  });

  it("leaves a confirmed finding for the instructor to decide", async () => {
    const flag = makeFlag({ finding_confirmed: true });
    stub({
      flag,
      onCorrect: success(flag, correction({ state: "consistent", kind: null, summary: "", arithmetic: {}, set_aside: false },
        { n: 82, mean: 3.47, mean_precision: 2, sd: 0.61, sd_precision: 2 })),
    });
    const dialog = await openForm(flag);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" }), { target: { value: "82" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    expect(await within(dialog).findByText(/You confirmed this finding earlier, so it stays confirmed/)).toBeInTheDocument();
  });

  it("shows the server's field refusals next to the field they name", async () => {
    stub({
      onCorrect: () => new Response(JSON.stringify({ error: {
        code: "stat_correction_invalid",
        message: "Some corrected values cannot be used. Nothing was saved.",
        details: { fields: [{ field: "mean_precision", message: "This value has more decimal places than the 2 stated for it." }] },
      } }), { status: 422 }),
    });
    const dialog = await openForm();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Mean" }), { target: { value: "3.471" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    const mean = within(dialog).getByRole("textbox", { name: "Correction for Mean" });
    await waitFor(() => expect(mean).toHaveAttribute("aria-invalid", "true"));
    expect(mean).toHaveAccessibleDescription(/more decimal places than the 2 stated/);
  });

  it("shows a refusal about the whole set above the buttons", async () => {
    stub({
      onCorrect: () => new Response(JSON.stringify({ error: {
        code: "stat_correction_invalid",
        message: "No value was changed. Enter the value as the manuscript prints it, then recheck.",
        details: { fields: [{ field: "values", message: "No value was changed. Enter the value as the manuscript prints it, then recheck." }] },
      } }), { status: 422 }),
    });
    const dialog = await openForm();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" }), { target: { value: "29" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    expect(await within(dialog).findByText(/No value was changed/)).toHaveAttribute("role", "alert");
  });

  it("offers a reload when the assessment changed and keeps what was typed", async () => {
    const fetchMock = stub({
      onCorrect: () => new Response(JSON.stringify({ error: {
        code: "conflict",
        message: "This assessment changed after you reviewed it. Your entry was not saved.",
      } }), { status: 409 }),
    });
    const dialog = await openForm();
    const n = within(dialog).getByRole("textbox", { name: "Correction for Sample size (n)" });
    fireEvent.change(n, { target: { value: "82" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Recheck with these values" }));
    expect(await within(dialog).findByText("This finding changed after you opened it")).toBeInTheDocument();
    expect(n).toHaveValue("82");
    const reportReads = () => fetchMock.mock.calls.filter(([input]) => new URL(input.toString(), "http://localhost").pathname === "/check-runs/20/report").length;
    const before = reportReads();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reload the finding" }));
    await waitFor(() => expect(reportReads()).toBeGreaterThan(before));
    await waitFor(() => expect(within(dialog).queryByText("This finding changed after you opened it")).not.toBeInTheDocument());
    expect(n).toHaveValue("82");
  });

  it("names the latest correction and how many there were on the finding", async () => {
    stub();
    const latest = correction({ state: "still_inconsistent", kind: "grimmer_inconsistent", summary: "", arithmetic: {} },
      { n: 30, mean: 3.47, mean_precision: 2, sd: 0.61, sd_precision: 2 });
    renderWithProviders(<StatCorrectionSection flag={makeFlag({ stat_values: { ...STAT, correction_count: 2, latest_correction: latest } })} />, { authInstructorId: 1 });
    expect(await screen.findByText(/Latest correction, .*\(2 corrections so far\)/)).toBeInTheDocument();
    expect(screen.getByText("Still a possible inconsistency")).toBeInTheDocument();
    expect(screen.getByText("Sample size (n) 30, Mean 3.47, Standard deviation (SD) 0.61")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Correct the values read from the manuscript" }));
    expect(within(screen.getByRole("dialog")).getByRole("textbox", { name: "Correction for Sample size (n)" })).toHaveValue("30");
  });

  it("offers no correction once the decision is recorded", async () => {
    stub({ report: { ...REPORT, decision: "approved" } });
    renderWithProviders(<StatCorrectionSection flag={makeFlag()} />, { authInstructorId: 1 });
    expect(await screen.findByText(/The decision on this report is recorded/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Correct the values/ })).not.toBeInTheDocument();
  });
});
