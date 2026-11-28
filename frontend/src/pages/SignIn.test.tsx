import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { renderWithProviders, stubFetchByPath } from "../test/renderWithProviders";
import { SignInPage } from "./SignIn";

const SIGNED_OUT = new Response(JSON.stringify({ error: { code: "unauthenticated", message: "x" } }), {
  status: 401,
});

function LocationProbe() {
  const location = useLocation();
  return <div>{`${location.pathname}${location.search}${location.hash}`}</div>;
}

describe("SignInPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows an inline validation message on empty submit, never a native alert (custom-everything rule)", async () => {
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});
    vi.stubGlobal("fetch", stubFetchByPath({ "/auth/me": SIGNED_OUT }));
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const summary = await screen.findByRole("alert");
    expect(summary).toHaveTextContent("Enter your email address.");
    expect(summary).toHaveTextContent("Enter your password.");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("moves focus to the error summary on empty submit (SPA focus-management rule)", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/auth/me": SIGNED_OUT }));
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const summary = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(summary));
  });

  it("shows a combined, non-field-specific message on wrong credentials (no user-enumeration)", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/auth/me": SIGNED_OUT,
        "/auth/login": new Response(
          JSON.stringify({ error: { code: "unauthenticated", message: "Incorrect email or password." } }),
          { status: 401 },
        ),
      }),
    );
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "prof@tip.edu.ph" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const summary = await screen.findByRole("alert");
    expect(summary).toHaveTextContent(
      "We could not sign you in with those details. Check your email and password and try again.",
    );
    expect(screen.getByLabelText("Email address")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Password")).toHaveAttribute("aria-invalid", "true");
    // The 401 path deliberately has no per-field message, so aria-describedby
    // must not point at a nonexistent id (WCAG 4.1.2, found live in review).
    expect(screen.getByLabelText("Email address")).not.toHaveAttribute("aria-describedby");
    expect(screen.getByLabelText("Password")).not.toHaveAttribute("aria-describedby");
  });

  it("tells instructors and panel members how each gets an account", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/auth/me": SIGNED_OUT }));
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByRole("heading", { level: 1, name: "Sign in to VERIDICAL" })).toBeInTheDocument();
    expect(
      screen.getByText((_, element) =>
        element?.tagName === "P"
        && element.textContent === "Instructors: accounts are issued by your program administrator.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText((_, element) =>
        element?.tagName === "P"
        && element.textContent
          === "Panel members: use the invite link your instructor sent you, then sign in here.",
      ),
    ).toBeInTheDocument();
  });

  it("shows a too-many-attempts warning, focused, when sign-in is rate limited", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/auth/me": SIGNED_OUT,
        "/auth/login": new Response(
          JSON.stringify({ error: { code: "rate_limited", message: "Too many attempts." } }),
          { status: 429 },
        ),
      }),
    );
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "prof@tip.edu.ph" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent("Too many sign-in attempts");
    expect(warning).toHaveTextContent("Wait a few minutes, then try again.");
    expect(warning).toHaveClass("signal-alert--warning");
    await waitFor(() => expect(document.activeElement).toBe(warning));
    // A wait is not a wrong password: the fields are not marked invalid.
    expect(screen.getByLabelText("Email address")).toHaveAttribute("aria-invalid", "false");
  });

  it("toggles password visibility via a labeled custom control, not a native affordance", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/auth/me": SIGNED_OUT }));
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    const passwordInput = screen.getByLabelText("Password");
    expect(passwordInput).toHaveAttribute("type", "password");

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordInput).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide password" })).toBeInTheDocument();
  });

  it("the form runs noValidate (custom validation owns the UX, not the browser)", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/auth/me": SIGNED_OUT }));
    const { container } = renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));
    expect(container.querySelector("form")).toHaveAttribute("novalidate");
  });

  it("BUG-011: a successful sign-in honors the deep-link that sent the visitor here, not a hardcoded /dashboard", async () => {
    vi.stubGlobal(
      "fetch",
      stubFetchByPath({
        "/auth/me": SIGNED_OUT,
        "/auth/login": { id: 1, email: "prof@tip.edu.ph", display_name: "Prof" },
      }),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/signin",
              state: {
                from: {
                  pathname: "/report/42",
                  search: "?section=flags",
                  hash: "#flag-9",
                },
              },
            },
          ]}
        >
          <Routes>
            <Route path="/signin" element={<SignInPage />} />
            <Route path="/report/:id" element={<LocationProbe />} />
            <Route path="/dashboard" element={<div>Dashboard page</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));

    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "prof@tip.edu.ph" },
    });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("/report/42?section=flags#flag-9")).toBeInTheDocument();
    expect(screen.queryByText("Dashboard page")).not.toBeInTheDocument();
  });

  it("the header logo is a real link back to the landing page (previously dead-ended a visitor here with no way back)", async () => {
    vi.stubGlobal("fetch", stubFetchByPath({ "/auth/me": SIGNED_OUT }));
    renderWithProviders(<SignInPage />);
    await waitFor(() => screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("link", { name: "VERIDICAL home" })).toHaveAttribute("href", "/");
  });
});
