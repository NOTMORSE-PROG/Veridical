import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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
  });
});

describe("SideNavShell rail and collapse", () => {
  it("collapses to a labelled rail, remembers it, and keeps every link's full name", async () => {
    renderShell("/library");
    const toggle = await screen.findByRole("button", { name: "Collapse navigation" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAttribute("aria-controls", screen.getByRole("navigation", { name: "Primary navigation" }).id);
    fireEvent.click(toggle);
    const expand = screen.getByRole("button", { name: "Expand navigation" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(window.localStorage.getItem(SIGNAL_NAVIGATION_COLLAPSED_KEY)).toBe("1");
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-nav-mode", "rail");
    for (const label of ["Manuscripts", "Rubrics", "Library", "History", "Settings"]) {
      expect(screen.getByRole("link", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("heading", { name: "Set up" })).toBeInTheDocument();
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
    const order = Array.from(document.querySelectorAll<HTMLElement>(".signal-app a, .signal-app button"))
      .map((node) => node.getAttribute("aria-label") ?? node.textContent ?? "");
    expect(order.slice(0, 5)).toEqual(["Skip to main content", "VERIDICAL, Overview", "Collapse navigation", "Overview", "Manuscripts"]);
    for (const link of within(navigation).getAllByRole("link")) {
      expect(link.tagName).toBe("A");
      expect(link).not.toHaveAttribute("tabindex");
    }
    expect(screen.getByRole("button", { name: "Collapse navigation" }).tagName).toBe("BUTTON");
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
      // The bar is decoration; the sentence beside it carries the numbers.
      expect(document.querySelector(".signal-meter")).toHaveAttribute("aria-hidden", "true");
    }
    expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("keeps the rail's quota link named by the full sentence", async () => {
    window.localStorage.setItem(SIGNAL_NAVIGATION_COLLAPSED_KEY, "1");
    renderShell("/library");
    const status = await screen.findByText(/Local AI request budget: 17 remaining/);
    expect(status.closest("a")).toHaveAttribute("href", "/settings#quota-heading");
    expect(status.closest("a")).toHaveAttribute("title", "17 of 20 AI requests left today");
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
