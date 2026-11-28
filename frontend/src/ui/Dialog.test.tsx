import { fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { taskModalActive } from "./modalActivity";

function Fixture({ customReturn = true }: { customReturn?: boolean }) {
  const [open, setOpen] = useState(false);
  const [preferHeading, setPreferHeading] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  return <div id="root">
    <h1 ref={headingRef} tabIndex={-1}>Continuation</h1>
    <button onClick={() => setOpen(true)}>Open control dialog</button>
    {open && <Dialog title="Control dialog" onClose={() => setOpen(false)}
      returnFocusTarget={customReturn ? () => preferHeading ? headingRef.current : null : undefined}
      fallbackFocusRef={customReturn ? headingRef : undefined}>
      <button onClick={() => setPreferHeading(true)}>Choose continuation</button>
    </Dialog>}
  </div>;
}

function open(customReturn = true) {
  render(<StrictMode><Fixture customReturn={customReturn} /></StrictMode>);
  const trigger = screen.getByRole("button", { name: "Open control dialog" });
  trigger.focus(); fireEvent.click(trigger);
  expect(document.getElementById("root")).toHaveAttribute("inert");
  return trigger;
}

describe("Dialog return focus", () => {
  it("includes the native closed disclosure in the keyboard cycle without entering its hidden content", () => {
    // A panel with no footer, so the body's own controls end the cycle.
    render(<Dialog title="Recorded event" initialFocus="title" placement="start" onClose={() => {}}>
      <details><summary>Technical record</summary><button>Hidden until expanded</button></details>
      <button hidden>Hidden control</button>
    </Dialog>);
    const title = screen.getByRole("heading", { name: "Recorded event" });
    expect(title).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(screen.getByText("Technical record")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getAllByRole("button", { name: "Close" })[0]).toHaveFocus();
    screen.getByText("Technical record").parentElement!.setAttribute("open", "");
    title.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Hidden until expanded" })).toHaveFocus();
  });

  it("skips disabled fieldset controls while retaining the enabled first-legend control", () => {
    render(<Dialog title="Recorded event" initialFocus="title" placement="start" onClose={() => {}}>
      <fieldset disabled><legend><button>Available legend action</button></legend><button>Disabled by fieldset</button></fieldset>
    </Dialog>);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Available legend action" })).toHaveFocus();
  });

  it("preserves ordinary captured-trigger return without any caller options", () => {
    const trigger = open(false);
    fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" })[0]);
    expect(trigger).toHaveFocus();
    expect(document.getElementById("root")).not.toHaveAttribute("inert");
  });

  it.each(["disabled", "detached", "hidden", "inert", "aria-hidden", "css-hidden"])(
    "uses the persistent fallback after the trigger becomes %s",
    (reason) => {
      const trigger = open();
      if (reason === "disabled") (trigger as HTMLButtonElement).disabled = true;
      else if (reason === "detached") trigger.remove();
      else if (reason === "css-hidden") trigger.style.display = "none";
      else trigger.setAttribute(reason, reason === "aria-hidden" ? "true" : "");
      fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" })[0]);
      expect(screen.getByRole("heading", { name: "Continuation" })).toHaveFocus();
      expect(document.getElementById("root")).not.toHaveAttribute("inert");
    },
  );

  it("reads the latest preferred target once at close without refocusing on resolver updates", () => {
    open();
    const choose = within(screen.getByRole("dialog")).getByRole("button", { name: "Choose continuation" });
    choose.focus(); fireEvent.click(choose);
    expect(choose).toHaveFocus();
    fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" })[0]);
    expect(screen.getByRole("heading", { name: "Continuation" })).toHaveFocus();
  });

  it.each([false, true])("preserves newer usable outside focus before preferred=%s or fallback restoration", (prefer) => {
    open();
    if (prefer) fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Choose continuation" }));
    const outside = document.createElement("button");
    outside.textContent = "New route or dialog focus";
    document.body.append(outside);
    try {
      outside.focus();
      fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Close" })[0]);
      expect(outside).toHaveFocus();
    } finally { outside.remove(); }
  });
});

describe("Dialog as the one modal", () => {
  afterEach(() => document.getElementById("root")?.remove());

  function withRoot() {
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
    return root;
  }

  it("is a labelled modal dialog outside the app root, which is inert while it is open", () => {
    const root = withRoot();
    const { unmount } = render(<Dialog title="Upload rubric" />, { container: root });
    const dialog = screen.getByRole("dialog", { name: "Upload rubric" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(root.contains(dialog)).toBe(false);
    expect(root).toHaveAttribute("inert");
    unmount();
    expect(root).not.toHaveAttribute("inert");
  });

  it.each([["md", undefined], ["lg", "lg"], ["xl", "xl"]] as const)("renders the %s size", (expected, size) => {
    render(<Dialog title="Sized" size={size} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("data-size", expected);
    expect(dialog).toHaveClass(`signal-dialog--${expected}`);
  });

  it("places the navigation drawer at the inline start with its own close name", () => {
    render(<Dialog title="Menu" placement="start" closeLabel="Close menu" onClose={() => {}}><a href="/x">Place</a></Dialog>);
    expect(screen.getByRole("dialog", { name: "Menu" })).toHaveClass("signal-dialog--start");
    expect(screen.getByRole("button", { name: "Close menu" })).toBeInTheDocument();
  });

  it("omits the close control and ignores Escape while there is no close handler", () => {
    render(<Dialog title="Working" actions={<button type="button">Wait</button>} />);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes from the close control and on Escape", () => {
    const onClose = vi.fn();
    render(<Dialog title="Closable" onClose={onClose} actions={<button type="button">Go</button>} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("keeps Tab and Shift+Tab inside the dialog", () => {
    render(<Dialog title="Trap" onClose={() => {}} actions={<><button type="button">Cancel</button><button type="button">Continue</button></>} />);
    const close = screen.getAllByRole("button", { name: "Close" })[0];
    const last = screen.getByRole("button", { name: "Continue" });
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  it.each(["hidden", "inert", "disabled"])("leaves retained %s content out of initial focus and both wrap targets", (mode) => {
    const blocked = <fieldset hidden={mode === "hidden"} inert={mode === "inert"} disabled={mode === "disabled"}>
      <button type="button">Retained private action</button>
    </fieldset>;
    render(<Dialog title="Session check" actions={blocked}>
      {blocked}
      <button type="button">First available</button>
      <button type="button">Last available</button>
    </Dialog>);
    const first = screen.getByRole("button", { name: "First available" });
    const last = screen.getByRole("button", { name: "Last available" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(first).toHaveFocus();
  });

  it("opens a form on its first field, not on the close control", () => {
    render(<Dialog title="Form" initialFocus="first-field" onClose={() => {}} actions={<button type="button">Save</button>}>
      <label>Group name<input /></label>
    </Dialog>);
    expect(screen.getByLabelText("Group name")).toHaveFocus();
  });

  it("opens long content on its title", () => {
    render(<Dialog title="Recorded event" initialFocus="title" onClose={() => {}}><button type="button">Later</button></Dialog>);
    expect(screen.getByRole("heading", { name: "Recorded event" })).toHaveFocus();
  });

  it("opens a destructive confirm on the action that keeps things as they are", () => {
    render(<Dialog title="Delete stored file?" initialFocus="safe-action" onClose={() => {}}
      actions={<><button type="button">Keep file</button><button type="button">Delete stored file</button></>}>
      <p>This cannot be undone.</p>
    </Dialog>);
    expect(screen.getByRole("button", { name: "Keep file" })).toHaveFocus();
  });

  it("opens on a control the caller marks", () => {
    render(<Dialog title="Menu" onClose={() => {}}><a href="/a">First place</a><a href="/b" data-dialog-initial-focus="">Marked place</a></Dialog>);
    expect(screen.getByRole("link", { name: "Marked place" })).toHaveFocus();
  });

  it("returns focus to the control that opened it", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open";
    document.body.appendChild(trigger);
    trigger.focus();
    const { unmount } = render(<Dialog title="Returning" actions={<button type="button">Go</button>} />);
    expect(trigger).not.toHaveFocus();
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("shows a stepper above the body and a note beside the footer buttons", () => {
    render(<Dialog title="Add manuscript" stepper={<nav aria-label="Process for this manuscript" />}
      footerNote="Nothing is checked until you start a check." actions={<button type="button">Continue</button>}>
      <p>Body</p>
    </Dialog>);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("navigation", { name: "Process for this manuscript" })).toBeInTheDocument();
    expect(within(dialog).getByText("Nothing is checked until you start a check.").closest("footer")).not.toBeNull();
  });

  it("pauses optional guidance for as long as it is open", () => {
    expect(taskModalActive()).toBe(false);
    const { unmount } = render(<Dialog title="Task" />);
    expect(taskModalActive()).toBe(true);
    unmount();
    expect(taskModalActive()).toBe(false);
  });
});

describe("Dialog footer", () => {
  it("gives a dialog with no actions of its own the same footer bar, with a way out", () => {
    const onClose = vi.fn();
    render(<Dialog title="History entry #11" onClose={onClose}><p>Recorded facts</p></Dialog>);
    const footer = screen.getByRole("dialog").querySelector("footer")!;
    const close = within(footer).getByRole("button", { name: "Close" });
    expect(close).toHaveClass("signal-button--secondary");
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps a dialog's own actions as its footer and adds nothing to them", () => {
    render(<Dialog title="Share this report" onClose={() => {}} actions={<><button type="button">Cancel</button><button type="button">Create read-only link</button></>} />);
    const footer = screen.getByRole("dialog").querySelector("footer")!;
    expect(within(footer).getAllByRole("button").map((button) => button.textContent)).toEqual(["Cancel", "Create read-only link"]);
  });

  it("compensates for the hidden page scrollbar so the page does not shift, and restores it on close", () => {
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: window.innerWidth - 15 });
    try {
      const { unmount } = render(<Dialog title="Locked" onClose={() => {}} />);
      expect(document.body.style.overflow).toBe("hidden");
      expect(document.body.style.paddingInlineEnd).toBe("15px");
      unmount();
      expect(document.body.style.overflow).toBe("");
      expect(document.body.style.paddingInlineEnd).toBe("");
    } finally {
      delete (document.documentElement as { clientWidth?: number }).clientWidth;
    }
  });
});
