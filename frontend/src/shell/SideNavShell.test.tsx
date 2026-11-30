import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isWorkbenchRoute,
  SIGNAL_NAVIGATION,
  SIGNAL_NAVIGATION_COLLAPSED_KEY,
  SIGNAL_NAVIGATION_SECTIONS,
} from "../config/signalRoutes";
import { renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { SideNavShell } from "./SideNavShell";

const ME = {
  id: 1,
  email: "instructor@demo.local",
  display_name: "Demo Instructor",
  onboarding_dismissed_at: "2026-01-01T00:00:00Z",
};

const LIVE_QUOTA = { mode: "live", key_state: "configured", calls_used: 3, calls_remaining: 17, daily_limit: 20 };

// The shell follows the same width thresholds as the stylesheet.
function setViewport(...matching: string[]) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matching.includes(query),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}
const NARROW = "(max-width: 1199px)";
const DRAWER = "(max-width: 1023px)";

function renderShell(route = "/library", handlers: Record<string, unknown> = {}) {
  const fetchMock = stubFetchByPath({ "/auth/session": { instructor: ME }, "/quota": LIVE_QUOTA, ...handlers });
  vi.stubGlobal("fetch", fetchMock);
  renderWithProviders(<SideNavShell><p>Route content</p></SideNavShell>, { route });
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("navigation data", () => {
  it("lists only destinations whose routes exist, each in a known section", () => {
    expect(SIGNAL_NAVIGATION.map((item) => [item.label, item.to])).toEqual([
      ["Overview", "/overview"],
      ["Manuscripts", "/dashboard"],
      ["Rubrics", "/rubric"],
      ["Student Outcomes", "/outcomes"],
      ["Panel", "/panel"],
      ["Library", "/library"],
      ["History", "/audit"],
      ["Settings", "/settings"],
      ["My score sheets", "/my-sheets"],
    ]);
    const sections = SIGNAL_NAVIGATION_SECTIONS.map((section) => section.id);
    for (const item of SIGNAL_NAVIGATION) expect(sections).toContain(item.section);
  });

  it("keeps a manuscript's check, report and finding pages under Manuscripts and both record pages under History", () => {
    const manuscripts = SIGNAL_NAVIGATION.find((item) => item.id === "manuscripts")!;
    for (const path of ["/dashboard", "/checks/4", "/report/4", "/report/4/document", "/flags/9"]) {
      expect(manuscripts.matches(path)).toBe(true);
    }
    const history = SIGNAL_NAVIGATION.find((item) => item.id === "history")!;
    expect(history.matches("/audit")).toBe(true);
    expect(history.matches("/stored-files")).toBe(true);
    expect(history.matches("/library")).toBe(false);
  });

  it("names the routes whose working area needs the width", () => {
    for (const path of ["/report/4/document", "/rubric/7/review", "/library/compare", "/library/12", "/flags/9"]) {
      expect(isWorkbenchRoute(path)).toBe(true);
    }
    for (const path of ["/dashboard", "/report/4", "/library", "/library/add", "/rubric", "/settings"]) {
      expect(isWorkbenchRoute(path)).toBe(false);
    }
  });
});

describe("SideNavShell navigation", () => {
  it("shows every destination with its section headings and marks the current place", async () => {
    renderShell("/library");
    const navigation = await screen.findByRole("navigation", { name: "Primary navigation" });
    for (const label of ["Overview", "Manuscripts", "Rubrics", "Library", "History", "Settings"]) {
      expect(within(navigation).getByRole("link", { name: label })).toBeInTheDocument();
    }
    expect(within(navigation).getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    expect(within(navigation).getByRole("link", { name: "Manuscripts" })).not.toHaveAttribute("aria-current");
    expect(within(navigation).getByRole("heading", { name: "Set up" })).toBeInTheDocument();
    expect(within(navigation).getByRole("list", { name: "Records" })).toBeInTheDocument();
    expect(screen.getAllByRole("navigation", { name: "Primary navigation" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Menu" })).not.toBeInTheDocument();
  });

  it("puts the skip link first and the page content in main", async () => {
    renderShell();
    await screen.findByRole("navigation", { name: "Primary navigation" });
    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(document.querySelector("a, button")).toBe(skip);
    expect(skip).toHaveAttribute("href", "#main-content");
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(within(main).getByText("Route content")).toBeInTheDocument();
  });

  it("marks the destination after the instructor follows a navigation link", async () => {
    renderShell();
    const navigation = await screen.findByRole("navigation", { name: "Primary navigation" });
    fireEvent.click(within(navigation).getByRole("link", { name: "History" }));
    await waitFor(() => expect(within(navigation).getByRole("link", { name: "History" })).toHaveAttribute("aria-current", "page"));
    expect(within(navigation).getByRole("link", { name: "Library" })).not.toHaveAttribute("aria-current");
  });

  it("links the brand to the landing destination by name", async () => {
    renderShell();
    expect(await screen.findByRole("link", { name: "VERIDICAL, Overview" })).toHaveAttribute("href", "/overview");
  });

  it("lists Overview first and marks it current on the Overview only", async () => {
    renderShell("/overview");
    const navigation = await screen.findByRole("navigation", { name: "Primary navigation" });
    const links = within(navigation).getAllByRole("link");
    expect(links[0]).toHaveAccessibleName("Overview");
    expect(links[0]).toHaveAttribute("href", "/overview");
    expect(links[0]).toHaveAttribute("aria-current", "page");
    expect(within(navigation).getByRole("link", { name: "Manuscripts" })).not.toHaveAttribute("aria-current");
  });

  it.each([[3, "Manuscripts, 3 need you"], [1, "Manuscripts, 1 needs you"]])(
    "counts %s manuscripts that need the instructor in the Manuscripts link's name",
    async (count, name) => {
      renderShell("/library", { "/stats": { needs_attention_count: count } });
      expect(await screen.findByRole("link", { name })).toHaveAttribute("href", "/dashboard");
    },
  );

  it("shows no count when nothing needs the instructor", async () => {
    renderShell("/library", { "/stats": { needs_attention_count: 0 } });
    await screen.findByRole("status", { name: /Local AI request budget: 17 remaining/ });
    expect(screen.getByRole("link", { name: "Manuscripts" })).toBeInTheDocument();
    expect(document.querySelector(".signal-count-badge")).toBeNull();
  });

  it.each([[27, "27"], [99, "99"], [100, "99+"], [1500, "99+"]])(
    "prints a count of %s on the badge as %s and keeps the real number in the link's name",
    async (count, printed) => {
      renderShell("/library", { "/stats": { needs_attention_count: count } });
      const link = await screen.findByRole("link", { name: `Manuscripts, ${count.toLocaleString()} need you` });
      const badge = link.querySelector(".signal-count-badge")!;
      expect(badge).toHaveTextContent(printed);
      // The words in the name say it; the pill is for the eye.
      expect(badge).toHaveAttribute("aria-hidden", "true");
    },
  );
});

// The tip beside an icon-only control. It is drawn for the eye only, so it
// is looked up among hidden elements.
function tips(): string[] {
  return screen.queryAllByRole("tooltip", { hidden: true }).map((tip) => tip.textContent ?? "");
}

// Real focus, as the Tab key gives it.
function focus(control: HTMLElement) {
  act(() => control.focus());
}

describe("SideNavShell rail and collapse", () => {
  it("collapses to an icon rail, remembers it, and keeps every link's full name", async () => {
    renderShell("/library");
    const toggle = await screen.findByRole("button", { name: "Collapse navigation" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAttribute("aria-controls", screen.getByRole("navigation", { name: "Primary navigation" }).id);
    fireEvent.click(toggle);
    const expand = screen.getByRole("button", { name: "Expand navigation" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(window.localStorage.getItem(SIGNAL_NAVIGATION_COLLAPSED_KEY)).toBe("1");
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "rail");
    for (const label of ["Overview", "Manuscripts", "Rubrics", "Student Outcomes", "Panel", "Library", "History", "Settings"]) {
      const link = screen.getByRole("link", { name: label });
      // The name is the link's own words, not a browser tooltip.
      expect(link).toHaveTextContent(label);
      expect(link).not.toHaveAttribute("title");
    }
    expect(screen.queryByRole("heading", { name: "Set up" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Records" })).toBeInTheDocument();
    fireEvent.click(expand);
    expect(window.localStorage.getItem(SIGNAL_NAVIGATION_COLLAPSED_KEY)).toBeNull();
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "expanded");
  });

  it("starts as a rail when the instructor collapsed it on an earlier visit", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library");
    expect(await screen.findByRole("button", { name: "Expand navigation" })).toBeInTheDocument();
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "rail");
  });

  it("is a rail on a workbench route, and expanding it there is not remembered", async () => {
    renderShell("/report/4/document");
    const expand = await screen.findByRole("button", { name: "Expand navigation" });
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "rail");
    fireEvent.click(expand);
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "expanded");
    expect(window.localStorage.getItem(SIGNAL_NAVIGATION_COLLAPSED_KEY)).toBeNull();
    // Leaving for another place ends the visit: an index page is expanded
    // because nothing was collapsed.
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page"));
    expect(screen.getByRole("button", { name: "Collapse navigation" })).toBeInTheDocument();
  });

  it("is a rail in a window narrower than 1200px", async () => {
    setViewport(NARROW);
    renderShell("/library");
    expect(await screen.findByRole("button", { name: "Expand navigation" })).toBeInTheDocument();
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "rail");
    expect(screen.queryByRole("button", { name: "Menu" })).not.toBeInTheDocument();
  });

  it("is operable by keyboard: links and the toggle are native controls in reading order", async () => {
    renderShell("/library");
    const navigation = await screen.findByRole("navigation", { name: "Primary navigation" });
    await screen.findByText("17 of 20 left");
    const order = Array.from(document.querySelectorAll<HTMLElement>(".signal-app a, .signal-app button"))
      .map((node) => node.getAttribute("aria-label") ?? node.textContent ?? "");
    // Places first, then the budget, the collapse control and the account.
    expect(order.slice(0, 4)).toEqual(["Skip to main content", "VERIDICAL, Overview", "Overview", "Manuscripts"]);
    const settings = order.indexOf("Settings");
    expect(order.slice(settings + 1, settings + 4)).toEqual([
      "AI requests today17 of 20 left",
      "Collapse navigation",
      "Account: Demo Instructor, Instructor",
    ]);
    for (const link of within(navigation).getAllByRole("link")) {
      expect(link.tagName).toBe("A");
      expect(link).not.toHaveAttribute("tabindex");
    }
    expect(screen.getByRole("button", { name: "Collapse navigation" }).tagName).toBe("BUTTON");
  });

  it("shows a control's name beside it in the rail on keyboard focus, and Escape puts it away", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library", { "/stats": { needs_attention_count: 27 } });
    const manuscripts = await screen.findByRole("link", { name: "Manuscripts, 27 need you" });
    expect(tips()).toEqual([]);
    focus(manuscripts);
    expect(tips()).toEqual(["Manuscripts, 27 need you"]);
    // The count sits on the icon's corner and the tip carries it in words.
    expect(manuscripts.querySelector(".signal-sidenav__pip")).toHaveTextContent("27");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tips()).toEqual([]);
    expect(manuscripts).toHaveFocus();
    // Moving on shows the next control's name, and leaving the rail none.
    const library = screen.getByRole("link", { name: "Library" });
    focus(library);
    expect(tips()).toEqual(["Library"]);
    act(() => library.blur());
    expect(tips()).toEqual([]);
  });

  it("shows the same name on hover and keeps it while the pointer is on the tip itself", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library");
    const history = await screen.findByRole("link", { name: "History" });
    fireEvent.mouseEnter(history.closest("li")!);
    const [tip] = screen.getAllByRole("tooltip", { hidden: true });
    expect(tip).toHaveTextContent("History");
    // The tip is part of the row, so reaching it does not leave the row.
    expect(history.closest("li")).toContainElement(tip);
    fireEvent.mouseLeave(history.closest("li")!);
    expect(tips()).toEqual([]);
  });

  it("names the collapse control, the budget and the account in rail tips", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library");
    await screen.findByRole("status", { name: /Local AI request budget: 17 remaining/ });
    focus(screen.getByRole("button", { name: "Expand navigation" }));
    expect(tips()).toEqual(["Expand navigation"]);
    const account = screen.getByRole("button", { name: "Account: Demo Instructor, Instructor" });
    focus(account);
    expect(tips()).toEqual(["Demo Instructor, Instructor"]);
    // The open panel says who is signed in, so the tip steps aside.
    fireEvent.click(account);
    expect(tips()).toEqual([]);
  });

  it("shows no tips where the words are already beside the icons", async () => {
    renderShell("/library");
    const library = await screen.findByRole("link", { name: "Library" });
    focus(library);
    fireEvent.mouseEnter(library.closest("li")!);
    focus(screen.getByRole("button", { name: "Collapse navigation" }));
    expect(tips()).toEqual([]);
  });
});

describe("SideNavShell drawer", () => {
  it("shows a Menu button in a narrow window and opens the navigation as a modal drawer", async () => {
    setViewport(NARROW, DRAWER);
    renderShell("/library");
    const menu = await screen.findByRole("button", { name: "Menu" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "drawer");

    menu.focus();
    fireEvent.click(menu);
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    expect(drawer).toHaveAttribute("aria-modal", "true");
    const navigation = within(drawer).getByRole("navigation", { name: "Primary navigation" });
    // Focus opens on the first destination.
    expect(within(navigation).getByRole("link", { name: "Overview" })).toHaveFocus();
    expect(within(navigation).getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    expect(within(drawer).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("traps focus in the drawer and returns it to Menu on Escape", async () => {
    setViewport(NARROW, DRAWER);
    renderShell("/library");
    const menu = await screen.findByRole("button", { name: "Menu" });
    menu.focus();
    fireEvent.click(menu);
    const drawer = screen.getByRole("dialog", { name: "Menu" });
    const close = within(drawer).getByRole("button", { name: "Close menu" });
    close.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(close);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeInTheDocument();
    expect(menu).toHaveFocus();
  });

  it("closes the drawer when a destination is chosen", async () => {
    setViewport(NARROW, DRAWER);
    renderShell("/library");
    fireEvent.click(await screen.findByRole("button", { name: "Menu" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Menu" })).getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Menu" })).not.toBeInTheDocument());
  });

  it("keeps the test mode notice in the top bar", async () => {
    setViewport(NARROW, DRAWER);
    renderShell("/library", { "/quota": { mode: "fake", calls_remaining: 300 } });
    expect(await screen.findByText("Test mode")).toBeInTheDocument();
  });
});

describe("SideNavShell status block", () => {
  it.each([
    ["unavailable", 17, "AI setup unavailable"], ["unavailable", 0, "AI setup unavailable"],
    ["not_checked", 17, "AI setup status unknown"], [undefined, 17, "AI setup status unknown"],
    ["future", 17, "AI setup status unknown"], ["configured", 0, "No AI requests left today"],
  ])("prioritizes setup state %s over remaining budget %s", async (key_state, calls_remaining, text) => {
    renderShell("/library", { "/quota": { mode: "live", key_state, calls_remaining } });
    expect((await screen.findAllByText(text as string)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/17 (remaining|left)/)).not.toBeInTheDocument();
  });

  it.each(["fake", "unknown"])("does not advertise available provider requests for %s budget data", async (state) => {
    renderShell("/library", { "/quota": { mode: state === "fake" ? "fake" : "live", calls_remaining: state === "fake" ? 300 : null } });
    await screen.findAllByText(state === "fake" ? "Test mode" : "AI setup status unknown");
    expect(screen.queryByText(/300 (remaining|left)/)).not.toBeInTheDocument();
    expect(screen.queryByText(/calls left/)).not.toBeInTheDocument();
  });

  it("shows the test mode notice in place of the meter and says the responses are fixtures", async () => {
    renderShell("/library", { "/quota": { mode: "fake", calls_remaining: 300, daily_limit: 300, key_state: "configured" } });
    const notice = (await screen.findByText("Test mode")).closest("[role='status']")!;
    expect(notice).toHaveTextContent("AI responses are fixtures.");
    expect(screen.queryByText("AI requests today")).not.toBeInTheDocument();
    expect(document.querySelector(".signal-meter")).toBeNull();
  });

  it.each(["available", "loading", "unavailable"])("states %s capacity in the navigation using reads only", async (state) => {
    const base = stubFetchByPath({ "/auth/session": { instructor: ME }, "/quota": LIVE_QUOTA });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/quota")) {
        if (state === "loading") return await new Promise<Response>(() => {});
        if (state === "unavailable") return new Response(JSON.stringify({ error: { code: "unavailable", message: "Controlled unavailable quota" } }), { status: 503 });
      }
      return base(input, init);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<SideNavShell><p>Route content</p></SideNavShell>);
    await screen.findByText(state === "available" ? "17 of 20 left" : state === "loading" ? /Loading local AI budget/ : "Local AI budget unavailable");
    const link = screen.getByText("AI requests today").closest("a")!;
    expect(link).toHaveAttribute("href", "/settings#quota-heading");
    if (state === "available") {
      expect(screen.getByRole("status", {
        name: "Local AI request budget: 17 remaining. AI configuration was found. Provider access and allowance have not been verified here.",
      })).toBeInTheDocument();
      // The ring is decoration; the sentence beside it carries the numbers.
      expect(document.querySelector(".signal-sidenav__ring")).toHaveAttribute("aria-hidden", "true");
    } else {
      // Nothing is drawn as a proportion when there is no number to draw.
      expect(document.querySelector(".signal-sidenav__ring")).toBeNull();
    }
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("keeps the rail's quota link named by the full sentence and puts the numbers in its tip", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library");
    const status = await screen.findByRole("status", { name: /Local AI request budget: 17 remaining/ });
    const link = status.closest("a")!;
    expect(link).toHaveAttribute("href", "/settings#quota-heading");
    // The two lines are separate blocks on screen; this harness has no layout.
    expect(link).toHaveAccessibleName(/^AI requests today ?Local AI request budget: 17 remaining/);
    expect(link).not.toHaveAttribute("title");
    focus(link);
    expect(tips()).toEqual(["17 of 20 AI requests left today"]);
  });

  it("swaps the ring for a warning mark when no requests are left", async () => {
    renderShell("/library", { "/quota": { mode: "live", key_state: "configured", calls_remaining: 0, daily_limit: 20 } });
    await screen.findByText("No AI requests left today");
    expect(document.querySelector(".signal-sidenav__ring")).toBeNull();
  });

  it("lets the keyboard reach the test mode notice in the rail and read it in a tip", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library", { "/quota": { mode: "fake", calls_remaining: 300 } });
    const notice = (await screen.findByText("Test mode")).closest<HTMLElement>("[role='status']")!;
    expect(notice).toHaveTextContent("AI responses are fixtures.");
    expect(notice).toHaveAttribute("tabindex", "0");
    focus(notice);
    expect(tips()).toEqual(["Test mode. AI responses are fixtures."]);
  });

  it("leaves the test mode notice out of the tab order where its words are on screen", async () => {
    renderShell("/library", { "/quota": { mode: "fake", calls_remaining: 300 } });
    const notice = (await screen.findByText("Test mode")).closest("[role='status']")!;
    expect(notice).not.toHaveAttribute("tabindex");
  });
});

describe("SideNavShell for a panelist", () => {
  const PANELIST = { id: 9, email: "cruz@example.edu", display_name: "Prof. Ana Cruz", role: "panelist", onboarding_dismissed_at: null };

  function renderPanelist(route = "/my-sheets") {
    return renderShell(route, { "/auth/session": { instructor: PANELIST }, "/health": { fake_llm: true } });
  }

  it("lists the one destination with its name, the collapse control and the account", async () => {
    renderPanelist();
    // The shell is drawn again for the role once the session is known.
    await screen.findByRole("button", { name: "Account: Prof. Ana Cruz, Panelist" });
    const navigation = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(navigation).getAllByRole("link")).toHaveLength(1);
    expect(within(navigation).getByRole("link", { name: "My score sheets" })).toHaveAttribute("aria-current", "page");
    // No group needs a heading when there is one place to go.
    expect(within(navigation).queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Settings" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Collapse navigation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account: Prof. Ana Cruz, Panelist" })).toBeInTheDocument();
    expect(await screen.findByText("Test mode")).toBeInTheDocument();
  });

  it("keeps every name in the rail and shows it in a tip on focus", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderPanelist();
    await screen.findByRole("button", { name: "Account: Prof. Ana Cruz, Panelist" });
    const sheets = screen.getByRole("link", { name: "My score sheets" });
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "rail");
    focus(sheets);
    expect(tips()).toEqual(["My score sheets"]);
    focus(screen.getByRole("button", { name: "Account: Prof. Ana Cruz, Panelist" }));
    expect(tips()).toEqual(["Prof. Ana Cruz, Panelist"]);
    const notice = (await screen.findByText("Test mode")).closest<HTMLElement>("[role='status']")!;
    focus(notice);
    expect(tips()).toEqual(["Test mode. AI responses are fixtures."]);
  });
});

describe("SideNavShell account", () => {
  it("names the account by person and role and opens a panel with the email", async () => {
    renderShell();
    const trigger = await screen.findByRole("button", { name: /Account: Demo Instructor/ });
    expect(trigger).toHaveTextContent("Instructor");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById("signal-account-panel")!;
    expect(trigger).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveTextContent("Signed in as Demo Instructor");
    expect(within(panel).getByText("instructor@demo.local")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Replay introduction" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("closes the account panel on Escape and restores keyboard focus", async () => {
    renderShell();
    const trigger = await screen.findByRole("button", { name: /Account/ });
    trigger.focus(); fireEvent.click(trigger);
    screen.getByRole("button", { name: "Sign out" }).focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("closes the account panel when keyboard focus leaves its final action", async () => {
    renderShell();
    const trigger = await screen.findByRole("button", { name: /Account/ });
    fireEvent.click(trigger);
    fireEvent.blur(screen.getByRole("button", { name: "Sign out" }), { relatedTarget: screen.getByText("Route content") });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
  });

  it("V-081: replay from Settings survives closing the account panel", async () => {
    const fetchMock = stubFetchByPath({
      "/auth/session": { instructor: ME },
      "/auth/onboarding/replay": { ...ME, onboarding_dismissed_at: null },
      "/quota": { calls_used: 3, calls_remaining: 17, daily_limit: 20 },
    });
    vi.stubGlobal("fetch", fetchMock);
    renderWithProviders(<SideNavShell><p>Route content</p><button type="button" data-tour="upload-format-cta">Upload rubric</button></SideNavShell>, { route: "/settings" });
    const trigger = await screen.findByRole("button", { name: /Account/ });
    trigger.getBoundingClientRect = () => ({ top: 100, left: 100, width: 120, height: 44, bottom: 144, right: 220 }) as DOMRect;
    screen.getByRole("button", { name: "Upload rubric" }).getBoundingClientRect = trigger.getBoundingClientRect;
    fireEvent.click(trigger);
    const replay = screen.getByRole("button", { name: "Replay introduction" });
    replay.getBoundingClientRect = trigger.getBoundingClientRect;
    fireEvent.click(replay);
    // BUG-303: replay starts the introduction now, at step 1, on the first
    // screen (this harness renders the shell on every path).
    expect(await screen.findByRole("dialog", { name: "Rubric comes first" })).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([input]) =>
      new URL(input.toString(), "http://localhost").pathname)).toEqual(["/auth/onboarding/replay"]);
  });
});
