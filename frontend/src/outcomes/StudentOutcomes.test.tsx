import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/renderWithProviders";
import { StudentOutcomesPage } from "./StudentOutcomes";

const SUMMARY = { id: 3, title: "BSIT outcomes", program_id: null, program: null, program_ids: [], programs: [], created_at: "", updated_at: "", outcome_count: 2, tagged_criteria_count: 4 };
const SET = { ...SUMMARY, outcomes: [
  { id: 71, code: "SO1", title: "Apply computing knowledge", description: "Apply knowledge of computing.", position: 0, tagged_criteria_count: 4 },
  { id: 72, code: "SO2", title: "Analyse a problem", description: null, position: 1, tagged_criteria_count: 0 },
] };

type Handler = (url: URL, init?: RequestInit) => Response | undefined;

function stub(sets: unknown[] = [SUMMARY], handler: Handler = () => undefined) {
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const own = handler(url, init);
    if (own) return own;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname === "/so-sets" && (!init?.method || init.method === "GET")) return json({ items: sets, total: sets.length, page: 1, page_size: 50 });
    if (url.pathname === "/so-sets/3" && (!init?.method || init.method === "GET")) return json(SET);
    if (url.pathname === "/programs") return json([{ id: 1, name: "IT" }]);
    return json({ error: { code: "internal", message: "no handler" } }, 404);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function renderPage() {
  return renderWithProviders(<StudentOutcomesPage />, { route: "/outcomes", authInstructorId: 1 });
}

describe("Student Outcomes screen", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("explains outcome sets on first use and shows the expected columns", async () => {
    stub([]);
    renderPage();
    expect(await screen.findByRole("heading", { name: "No outcomes yet" })).toBeVisible();
    // One line and the two actions on the surface; the explanation and the
    // file format each open with a click.
    expect(screen.getByText(/Outcome sets list what your program says its graduates can do/)).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "What outcome sets are for" }));
    expect(screen.getByText(/Outcome sets list what your program says its graduates can do/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "File format and example" }));
    expect(screen.getByRole("table", { name: "Example of the expected columns" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Upload outcomes file" })).toBeVisible();
  });

  it("shows a loading state, then an error with a retry that reloads", async () => {
    let fail = true;
    stub([SUMMARY], (url) => (url.pathname === "/so-sets" && fail ? json({ error: { code: "internal", message: "down" } }, 503) : undefined));
    renderPage();
    expect(screen.getByText("Loading outcome sets")).toBeInTheDocument();
    expect(await screen.findByText("Outcomes could not be loaded")).toBeVisible();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("rowheader", { name: "SO1" })).toBeVisible();
  });

  it("adds an outcome by replacing the set's list, keeping existing ids", async () => {
    const fetcher = stub([SUMMARY], (url, init) => url.pathname === "/so-sets/3/outcomes" && init?.method === "PUT"
      ? json({ so_set: SET, removed_outcome_ids: [], removed_tag_count: 0 }) : undefined);
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: "Add outcome" }));
    const dialog = await screen.findByRole("dialog", { name: "Add outcome" });
    fireEvent.change(within(dialog).getByLabelText("Code"), { target: { value: "so1" } });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Duplicate" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save outcome" }));
    expect(within(dialog).getByText("This code is already used in this set.")).toBeVisible();
    fireEvent.change(within(dialog).getByLabelText("Code"), { target: { value: "SO3" } });
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Design a solution" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save outcome" }));
    await waitFor(() => expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const [, init] = fetcher.mock.calls.find(([, call]) => call?.method === "PUT")!;
    expect(JSON.parse(String(init!.body)).outcomes).toEqual([
      { id: 71, code: "SO1", title: "Apply computing knowledge", description: "Apply knowledge of computing." },
      { id: 72, code: "SO2", title: "Analyse a problem", description: null },
      { code: "SO3", title: "Design a solution", description: null },
    ]);
    expect(await screen.findByText("SO3 added.")).toBeInTheDocument();
  });

  it("names how many criteria lose a tag before deleting an outcome in use, then removes it with force", async () => {
    const puts: string[] = [];
    stub([SUMMARY], (url, init) => {
      if (url.pathname !== "/so-sets/3/outcomes" || init?.method !== "PUT") return undefined;
      puts.push(url.search);
      return json({ so_set: { ...SET, outcomes: [SET.outcomes[1]] }, removed_outcome_ids: [71], removed_tag_count: 4 });
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Delete SO1" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete SO1?" });
    expect(within(dialog).getByText(/4 criteria are tagged with SO1. Deleting it removes the tag from them. Reports already recorded keep their roll-up./)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Keep outcome" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete outcome" }));
    expect(await screen.findByText("SO1 deleted. 4 criterion tags were removed.")).toBeInTheDocument();
    expect(puts).toEqual(["?force=true"]);
  });

  it("lists the server's problems row by row when an import is refused", async () => {
    stub([SUMMARY], (url, init) => url.pathname === "/so-sets/import" && init?.method === "POST"
      ? json({ error: { code: "invalid_student_outcomes", message: "Some outcomes could not be saved. Correct the rows listed and try again. Nothing was saved.",
        details: { errors: [{ row: 3, field: "code", message: "Enter a code." }, { row: null, field: null, message: "The file lists no outcomes." }] } } }, 422)
      : undefined);
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: "Upload outcomes file" }));
    const dialog = await screen.findByRole("dialog", { name: "Upload outcomes file" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Import outcomes" }));
    expect(within(dialog).getByText("Choose a CSV or JSON file.")).toBeVisible();
    fireEvent.change(within(dialog).getByLabelText("Outcomes file"), { target: { files: [new File(["code,title\n"], "so.csv", { type: "text/csv" })] } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Import outcomes" }));
    expect(await within(dialog).findByText("Row 3, code: Enter a code.")).toBeVisible();
    expect(within(dialog).getByText("Whole file: The file lists no outcomes.")).toBeVisible();
  });

  it("opens the newly imported set and says it was imported, even before the list has read it again", async () => {
    const imported = { id: 9, title: "BSIT Student Outcomes 2026", program_id: null, program: null, program_ids: [], programs: [], created_at: "", updated_at: "",
      outcomes: [{ id: 91, code: "SO7", title: "Communicate", description: null, position: 0, tagged_criteria_count: 0 }] };
    // The set list keeps answering without the new set, as a slow reload would.
    stub([SUMMARY], (url, init) => {
      if (url.pathname === "/so-sets/import" && init?.method === "POST") return json(imported);
      if (url.pathname === "/so-sets/9") return json(imported);
      return undefined;
    });
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: "Upload outcomes file" }));
    const dialog = await screen.findByRole("dialog", { name: "Upload outcomes file" });
    fireEvent.change(within(dialog).getByLabelText("Outcomes file"), { target: { files: [new File(["code,title"], "so.csv", { type: "text/csv" })] } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Import outcomes" }));
    expect(await screen.findByText("BSIT Student Outcomes 2026 imported with 1 outcome.")).toBeInTheDocument();
    expect(await screen.findByRole("rowheader", { name: "SO7" })).toBeVisible();
    expect(screen.queryByRole("rowheader", { name: "SO1" })).not.toBeInTheDocument();
  });

  it("creates a set for several programs and sends every chosen program id", async () => {
    const created = { ...SUMMARY, id: 12, title: "Both programs", program_ids: [1, 2], programs: ["IT", "CS"], outcomes: [] };
    let body: unknown;
    stub([SUMMARY], (url, init) => {
      if (url.pathname === "/programs") return json([{ id: 1, name: "IT" }, { id: 2, name: "CS" }, { id: 3, name: "Other" }]);
      if (url.pathname === "/so-sets" && init?.method === "POST") { body = JSON.parse(String(init.body)); return json(created, 201); }
      if (url.pathname === "/so-sets/12") return json(created);
      return undefined;
    });
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: /New outcome set|Start an empty set/ }));
    const dialog = await screen.findByRole("dialog", { name: "New outcome set" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Both programs" } });
    expect(within(dialog).getByRole("checkbox", { name: "Every program" })).toBeChecked();
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "IT" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "CS" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create set" }));
    await waitFor(() => expect(body).toEqual({ title: "Both programs", program_ids: [1, 2] }));
  });

  it("treats ticking every program as Every program", async () => {
    let body: unknown;
    stub([SUMMARY], (url, init) => {
      if (url.pathname === "/programs") return json([{ id: 1, name: "IT" }, { id: 2, name: "CS" }]);
      if (url.pathname === "/so-sets" && init?.method === "POST") { body = JSON.parse(String(init.body)); return json({ ...SUMMARY, id: 12, outcomes: [] }, 201); }
      return undefined;
    });
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: /New outcome set|Start an empty set/ }));
    const dialog = await screen.findByRole("dialog", { name: "New outcome set" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "All" } });
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "IT" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "CS" }));
    expect(within(dialog).getByRole("checkbox", { name: "Every program" })).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "Create set" }));
    await waitFor(() => expect(body).toEqual({ title: "All", program_ids: [] }));
  });

  it("sends every chosen program with an imported file", async () => {
    const imported = { ...SUMMARY, id: 9, title: "so", program_ids: [1], programs: ["IT"],
      outcomes: [{ id: 91, code: "SO7", title: "Communicate", description: null, position: 0, tagged_criteria_count: 0 }] };
    let sent: string[] = [];
    stub([SUMMARY], (url, init) => {
      if (url.pathname === "/programs") return json([{ id: 1, name: "IT" }, { id: 2, name: "CS" }]);
      if (url.pathname === "/so-sets/import" && init?.method === "POST") {
        sent = (init.body as FormData).getAll("program_ids").map(String);
        return json(imported);
      }
      if (url.pathname === "/so-sets/9") return json(imported);
      return undefined;
    });
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: "Upload outcomes file" }));
    const dialog = await screen.findByRole("dialog", { name: "Upload outcomes file" });
    fireEvent.change(within(dialog).getByLabelText("Outcomes file"), { target: { files: [new File(["code,title"], "so.csv", { type: "text/csv" })] } });
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "IT" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Import outcomes" }));
    await waitFor(() => expect(sent).toEqual(["1"]));
  });

  it("shows each set as a card with its codes and tagged criteria, and opens the one chosen", async () => {
    const other = { id: 9, title: "BSCS outcomes", program_id: 1, program: "CS", program_ids: [1], programs: ["CS"], created_at: "", updated_at: "", outcome_count: 1, tagged_criteria_count: 1 };
    stub([SUMMARY, other], (url) => url.pathname === "/so-sets/9"
      ? json({ ...other, outcomes: [{ id: 90, code: "CS-a", title: "Design", description: null, position: 0, tagged_criteria_count: 1 }] }) : undefined);
    renderPage();
    const cards = within(await screen.findByRole("list", { name: "Outcome sets" }));
    const first = cards.getByRole("button", { name: /BSIT outcomes/ });
    expect(first).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(within(first).getByLabelText("2 outcomes")).toHaveTextContent("SO1SO2"));
    expect(within(first).getByText("Tagged in 4 criteria")).toBeVisible();
    expect(within(first).getByText("Every program")).toBeVisible();
    const second = cards.getByRole("button", { name: /BSCS outcomes/ });
    expect(within(second).getByText("Tagged in 1 criterion")).toBeVisible();
    expect(second).not.toHaveAttribute("aria-current");
    fireEvent.click(second);
    expect(await screen.findByRole("rowheader", { name: "CS-a" })).toBeVisible();
    expect(cards.getByRole("button", { name: /BSCS outcomes/ })).toHaveAttribute("aria-current", "true");
  });

  it("asks again with the tag count when a set's outcomes are in use, and deletes with force", async () => {
    const deletes: string[] = [];
    stub([SUMMARY], (url, init) => {
      if (url.pathname !== "/so-sets/3" || init?.method !== "DELETE") return undefined;
      deletes.push(url.search);
      return url.search ? json({ deleted_so_set_id: 3, removed_tag_count: 4 })
        : json({ error: { code: "student_outcome_in_use", message: "In use.", details: { outcome_ids: [71], tag_count: 4 } } }, 409);
    });
    renderPage();
    await screen.findByRole("rowheader", { name: "SO1" });
    fireEvent.click(screen.getByRole("button", { name: "Delete set" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete BSIT outcomes?" });
    expect(within(dialog).getByText(/4 criterion tags/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete set and remove tags" }));
    expect(await screen.findByText("Outcome set deleted. 4 criterion tags were removed.")).toBeInTheDocument();
    expect(deletes).toEqual(["?force=true"]);
  });
});
