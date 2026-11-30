import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CurrentGroup } from "../api/types";
import { renderWithProviders } from "../test/renderWithProviders";
import { GroupDetailsEdit } from "./GroupDetailsEdit";

const GROUP: CurrentGroup = {
  id: 4, name: "VERIDICAL", member_names: ["Ana Cruz"], program_id: null, program: null, title: "Chapter 1: Introduction",
};

function stubPatch(response: Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString(), "http://localhost");
    if (url.pathname === "/auth/session") {
      return new Response(JSON.stringify({ instructor: { id: 1, email: "i@demo.local", display_name: "I" } }), { status: 200 });
    }
    if (url.pathname === "/groups/4" && init?.method === "PATCH") return response.clone();
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("GroupDetailsEdit", () => {
  it("sends only the corrected title and reports success", async () => {
    const fetchMock = stubPatch(new Response(JSON.stringify({ ...GROUP, title: "Readiness Checking" }), { status: 200 }));
    const onDone = vi.fn();
    renderWithProviders(<GroupDetailsEdit group={GROUP} onDone={onDone} />, { authInstructorId: 1 });
    fireEvent.change(screen.getByLabelText("Capstone title"), { target: { value: "  Readiness Checking " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH")!;
    expect(JSON.parse(String(patch[1]!.body))).toEqual({ title: "Readiness Checking" });
  });

  it("refuses an empty name before sending anything", () => {
    const fetchMock = stubPatch(new Response("{}", { status: 200 }));
    renderWithProviders(<GroupDetailsEdit group={GROUP} onDone={vi.fn()} />, { authInstructorId: 1 });
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Enter a group name.")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("shows the server's reason when the name is taken", async () => {
    stubPatch(new Response(JSON.stringify({ error: { code: "conflict", message: 'You already have a group named "Atlas". Choose another name.' } }), { status: 409 }));
    const onDone = vi.fn();
    renderWithProviders(<GroupDetailsEdit group={GROUP} onDone={onDone} />, { authInstructorId: 1 });
    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "Atlas" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent('You already have a group named "Atlas".');
    expect(onDone).not.toHaveBeenCalled();
  });

  it("closes without a request when nothing changed", () => {
    const fetchMock = stubPatch(new Response("{}", { status: 200 }));
    const onDone = vi.fn();
    renderWithProviders(<GroupDetailsEdit group={GROUP} onDone={onDone} />, { authInstructorId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onDone).toHaveBeenCalledWith(false);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });
});
