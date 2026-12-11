import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { SignInPage } from "../pages/SignIn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequireAuth } from "../auth/RequireAuth";
import { accountRole, isPanelistPath } from "../config/signalRoutes";
import { SideNavShell } from "../shell/SideNavShell";
import { renderWithProviders } from "../test/renderWithProviders";
import { routeFetch } from "../test/routeFetch";
import { RequireRole } from "./RoleGate";

const PANELIST = { id: 9, email: "cruz@example.edu", display_name: "Prof. Ana Cruz", role: "panelist", onboarding_dismissed_at: null };
const INSTRUCTOR = { id: 1, email: "teach@example.edu", display_name: "Demo Instructor", role: "instructor", onboarding_dismissed_at: "2026-11-01T00:00:00Z" };

function stub(me: unknown) {
  const { fetcher, requests } = routeFetch({
    "/auth/session": { instructor: me },
    "/health": { fake_llm: true },
    "/quota": { mode: "fake" },
    "/stats": { needs_attention_count: 2 },
  });
  vi.stubGlobal("fetch", fetcher);
  return requests;
}

describe("panelist shell (V-109)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives a panelist a top bar of their own: product name, My manuscripts, role, test mode and account", async () => {
    const requests = stub(PANELIST);
    // As in the app, the shell renders only once the session is known.
    renderWithProviders(<RequireAuth><SideNavShell><RequireRole role="panelist"><p>Home</p></RequireRole></SideNavShell></RequireAuth>, { route: "/my-sheets" });
    await screen.findByText("Home");
    const nav = await screen.findByRole("navigation", { name: "Primary navigation" });
    await waitFor(() => expect(within(nav).getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/my-sheets"]));
    expect(within(nav).getByRole("link", { name: "My manuscripts" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "VERIDICAL, My manuscripts" })).toHaveAttribute("href", "/my-sheets");
    // The role is said in words, beside the bar's own accent.
    const bar = document.querySelector<HTMLElement>(".signal-panelist-bar")!;
    expect(within(bar).getByText("Panelist")).toBeInTheDocument();
    expect(document.querySelector(".signal-app")).toHaveAttribute("data-role", "panelist");
    expect(await screen.findByText("Test mode")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account: Prof. Ana Cruz, Panelist" })).toBeInTheDocument();
    // No instructor side navigation, no set-up or record destinations, nothing admin-like.
    expect(document.querySelector(".signal-sidenav")).toBeNull();
    for (const name of ["Overview", "Rubrics", "Panel", "Library", "History", "Settings"]) {
      expect(screen.queryByRole("link", { name })).not.toBeInTheDocument();
    }
    // Instructor-only reads are never asked for in a panelist session.
    expect(requests.some((request) => request.path === "/quota" || request.path === "/stats")).toBe(false);
  });

  it("opens the account menu with the email, change password and sign out, and closes it on Escape", async () => {
    stub(PANELIST);
    renderWithProviders(<RequireAuth><SideNavShell><p>Home</p></SideNavShell></RequireAuth>, { route: "/my-sheets" });
    const trigger = await screen.findByRole("button", { name: "Account: Prof. Ana Cruz, Panelist" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    const panel = document.getElementById("signal-account-panel")!;
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(panel).toHaveTextContent("cruz@example.edu");
    expect(within(panel).getByRole("button", { name: "Change password" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("answers an instructor address with a plain not-available page and a way home", async () => {
    stub(PANELIST);
    renderWithProviders(<SideNavShell><RequireRole role="instructor"><p>Overview content</p></RequireRole></SideNavShell>, { route: "/overview" });
    expect(await screen.findByRole("heading", { level: 1, name: "This page is not part of your access" })).toBeInTheDocument();
    expect(screen.queryByText("Overview content")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to my manuscripts" })).toHaveAttribute("href", "/my-sheets");
  });

  it("keeps the instructor shell unchanged", async () => {
    stub(INSTRUCTOR);
    renderWithProviders(<SideNavShell><RequireRole role="instructor"><p>Overview content</p></RequireRole></SideNavShell>, { route: "/overview" });
    const nav = await screen.findByRole("navigation", { name: "Primary navigation" });
    await waitFor(() => expect(within(nav).getByRole("link", { name: "Panel" })).toHaveAttribute("href", "/panel"));
    expect(within(nav).queryByRole("link", { name: "My manuscripts" })).not.toBeInTheDocument();
    // The instructor keeps the side navigation; the panelist's bar is not drawn.
    expect(document.querySelector(".signal-sidenav")).not.toBeNull();
    expect(document.querySelector(".signal-panelist-bar")).toBeNull();
    expect(document.querySelector(".signal-app")).not.toHaveAttribute("data-role");
    expect(screen.getByText("Overview content")).toBeInTheDocument();
  });

  it("reads an account without a role as an instructor and knows the panelist paths", () => {
    expect(accountRole({})).toBe("instructor");
    expect(accountRole({ role: "panelist" })).toBe("panelist");
    expect(isPanelistPath("/my-sheets")).toBe(true);
    expect(isPanelistPath("/my-sheets/4")).toBe(true);
    expect(isPanelistPath("/my-sheetsx")).toBe(false);
    expect(isPanelistPath("/overview")).toBe(false);
  });

  it("sends a panelist who signs in to their own home, even from a remembered instructor address", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/auth/session": { instructor: null }, "POST /auth/login": PANELIST }).fetcher);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([
      { path: "/signin", element: <SignInPage /> },
      { path: "/my-sheets", element: <h1>Panelist home</h1> },
      { path: "/overview", element: <h1>Overview</h1> },
    ], { initialEntries: [{ pathname: "/signin", state: { from: { pathname: "/overview" } } }] });
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.change(await screen.findByLabelText("Email address"), { target: { value: "cruz@example.edu" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a-long-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Panelist home" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/my-sheets");
  });
});
