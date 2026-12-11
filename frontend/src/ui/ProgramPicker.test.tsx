import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ProgramPicker } from "./ProgramPicker";

const PROGRAMS = [{ id: 1, name: "Alpha" }, { id: 2, name: "Beta" }, { id: 3, name: "Gamma" }];

function Harness({ start = [] as number[] }) {
  const [value, setValue] = useState<number[]>(start);
  return (
    <>
      <ProgramPicker programs={PROGRAMS} value={value} onChange={setValue} legend="Programs" />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}

describe("ProgramPicker", () => {
  it("lists every program the server gives, with Every program checked for an empty choice", () => {
    render(<Harness />);
    expect(screen.getByRole("group", { name: "Programs" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Every program" })).toBeChecked();
    for (const name of ["Alpha", "Beta", "Gamma"]) expect(screen.getByRole("checkbox", { name })).not.toBeChecked();
  });

  it("choosing programs turns Every program off and keeps ids sorted", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Gamma" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Alpha" }));
    expect(screen.getByTestId("value")).toHaveTextContent("[1,3]");
    expect(screen.getByRole("checkbox", { name: "Every program" })).not.toBeChecked();
  });

  it("choosing Every program clears the programs, and unchecking the last program returns to it", () => {
    render(<Harness start={[1, 2]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Every program" }));
    expect(screen.getByTestId("value")).toHaveTextContent("[]");
    fireEvent.click(screen.getByRole("checkbox", { name: "Beta" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Beta" }));
    expect(screen.getByRole("checkbox", { name: "Every program" })).toBeChecked();
  });

  it("is keyboard operable as plain checkboxes", () => {
    render(<Harness />);
    const alpha = screen.getByRole("checkbox", { name: "Alpha" });
    alpha.focus();
    expect(alpha).toHaveFocus();
    fireEvent.click(alpha);
    expect(alpha).toBeChecked();
  });
});
