import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../test/renderWithProviders";
import { apiError, routeFetch } from "../test/routeFetch";
import { InviteLinkDialog } from "./InviteLinkDialog";
import { InvitePage } from "./InvitePage";
import { PanelPage } from "./PanelPage";

const TOKEN = "tok_secret_123";
const PREVIEW = { display_name: "Prof. Ana Cruz", email: "cruz@example.edu", expires_at: "2026-12-01T07:52:00Z" };
const SIGNED_OUT = { instructor: null };

function renderInvite(entry = `/invite/${TOKEN}`) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/invite/:token?", element: <InvitePage /> },
    { path: "/my-sheets", element: <h1>My score sheets home</h1> },
    { path: "/signin", element: <h1>Sign in page</h1> },
  ], { initialEntries: [entry] });
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  return Object.assign(router, { queryClient });
}

function cachedText(queryClient: QueryClient): string {
  return JSON.stringify([
    ...queryClient.getMutationCache().getAll().map((mutation) => [mutation.state.variables, mutation.state.data]),
    ...queryClient.getQueryCache().getAll().map((query) => query.queryKey),
  ]);
}

describe("invite set-password page (V-109, 4.12)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows who the link is for, takes the token out of the address, and signs the panelist in", async () => {
    const { fetcher, requests } = routeFetch({
      "/auth/session": SIGNED_OUT,
      [`/auth/invite/${TOKEN}`]: PREVIEW,
      [`POST /auth/invite/${TOKEN}`]: { id: 9, email: PREVIEW.email, display_name: PREVIEW.display_name, role: "panelist", onboarding_dismissed_at: null },
    });
    vi.stubGlobal("fetch", fetcher);
    const router = renderInvite();
    expect(await screen.findByRole("heading", { level: 1, name: "Set your password" })).toBeInTheDocument();
    expect(screen.getByText("cruz@example.edu")).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe("/invite"));
    // Neither the address nor the history entry keeps the token.
    expect(router.state.location.state).toBeNull();
    expect(screen.getByText("At least 8 characters.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "a-long-password" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "a-long-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
    expect(await screen.findByRole("heading", { name: "My score sheets home" })).toBeInTheDocument();
    expect(requests.find((request) => request.method === "POST")?.body).toEqual({ password: "a-long-password" });
    // The spent link's preview is not read again after signing in.
    await waitFor(() => expect(cachedText(router.queryClient)).not.toContain("a-long-password"));
    expect(requests.filter((request) => request.path === `/auth/invite/${TOKEN}` && request.method === "GET")).toHaveLength(1);
  });

  it("asks for the link again after a refresh, since the page keeps no copy of it", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/auth/session": SIGNED_OUT }).fetcher);
    renderInvite("/invite");
    expect(await screen.findByRole("heading", { level: 1, name: "Open your invite link again" })).toBeInTheDocument();
  });

  it("keeps no password in the mutation cache after a failed attempt", async () => {
    const { fetcher } = routeFetch({
      "/auth/session": SIGNED_OUT,
      [`/auth/invite/${TOKEN}`]: PREVIEW,
      [`POST /auth/invite/${TOKEN}`]: apiError(500, "internal", "x"),
    });
    vi.stubGlobal("fetch", fetcher);
    const router = renderInvite();
    await screen.findByRole("heading", { name: "Set your password" });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "a-long-password" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "a-long-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
    expect(await screen.findByText(/Your password was not set/)).toBeInTheDocument();
    await waitFor(() => expect(cachedText(router.queryClient)).not.toContain("a-long-password"));
  });

  it("checks the password rule and the confirmation before sending anything", async () => {
    const { fetcher, requests } = routeFetch({ "/auth/session": SIGNED_OUT, [`/auth/invite/${TOKEN}`]: PREVIEW });
    vi.stubGlobal("fetch", fetcher);
    renderInvite();
    await screen.findByRole("heading", { name: "Set your password" });
    fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
    expect(await screen.findByText("Enter a password.")).toBeInTheDocument();
    expect(screen.getByLabelText("New password")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
    expect(await screen.findByText("Use at least 8 characters.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "long-enough-1" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "long-enough-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
    expect(await screen.findByText("The two passwords do not match.")).toBeInTheDocument();
    expect(requests.some((request) => request.method === "POST")).toBe(false);
  });

  it("gives one message for a link that cannot be used", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/auth/session": SIGNED_OUT,
      [`/auth/invite/${TOKEN}`]: apiError(410, "invite_invalid", "This invite link cannot be used."),
    }).fetcher);
    renderInvite();
    expect(await screen.findByRole("heading", { level: 1, name: "This invite link cannot be used" })).toBeInTheDocument();
    expect(screen.getByText(/Ask the instructor who invited you for a new link/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute("href", "/signin");
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
  });

  it("says to wait when attempts are rate limited", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/auth/session": SIGNED_OUT,
      [`/auth/invite/${TOKEN}`]: apiError(429, "rate_limited", "Too many attempts."),
    }).fetcher);
    renderInvite();
    expect(await screen.findByText("Too many attempts. Wait a few minutes and try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("signs the other account out and goes straight on to the password form", async () => {
    let signedIn = true;
    const { fetcher, requests } = routeFetch({
      "/auth/session": () => ({ instructor: signedIn ? { id: 1, email: "t@example.edu", display_name: "Demo Instructor", role: "instructor", onboarding_dismissed_at: null } : null }),
      "POST /auth/logout": () => { signedIn = false; return { ok: true }; },
      [`/auth/invite/${TOKEN}`]: PREVIEW,
    });
    vi.stubGlobal("fetch", fetcher);
    renderInvite();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and continue" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Set your password" })).toBeInTheDocument();
    expect(screen.getByText("cruz@example.edu")).toBeInTheDocument();
    expect(requests.some((request) => request.method === "POST" && request.path === "/auth/logout")).toBe(true);
  });

  it("asks someone signed in as another account to sign out first", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/auth/session": { instructor: { id: 1, email: "t@example.edu", display_name: "Demo Instructor", role: "instructor", onboarding_dismissed_at: null } },
      [`/auth/invite/${TOKEN}`]: PREVIEW,
    }).fetcher);
    renderInvite();
    expect(await screen.findByRole("heading", { name: "You are signed in as Demo Instructor" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out and continue" })).toBeInTheDocument();
  });
});

function renderPanel() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const router = createMemoryRouter([{ path: "*", element: <PanelPage /> }], { initialEntries: ["/panel"] });
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  return queryClient;
}

describe("one-time link dialog (V-109, 4.11)", () => {
  let setItem: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { setItem = vi.spyOn(Storage.prototype, "setItem"); });
  afterEach(() => { setItem.mockRestore(); vi.unstubAllGlobals(); });

  const link = { name: "Prof. Ana Cruz", url: `http://localhost:5173/invite/${TOKEN}`, expiresAt: "2026-12-01T07:52:00Z", reissued: false };

  it("copies the link, says so, and never writes it to browser storage", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const onClose = vi.fn();
    render(<InviteLinkDialog link={link} onClose={onClose} />);
    expect(screen.getByRole("textbox", { name: "One-time invite link" })).toHaveValue(link.url);
    fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Copy link" })[0]);
    expect(await screen.findByText("Link copied.")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(link.url);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it("falls back to the browser's copy command when the clipboard is refused", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    const onClose = vi.fn();
    render(<InviteLinkDialog link={link} onClose={onClose} />);
    fireEvent.click(within(screen.getByRole("dialog")).getAllByRole("button", { name: "Copy link" })[0]);
    expect(await screen.findByText("Link copied.")).toBeInTheDocument();
    expect(execCommand).toHaveBeenCalledWith("copy");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
    Object.defineProperty(document, "execCommand", { value: undefined, configurable: true });
  });

  it("shows the link shortened so it reads as a link, and the whole link on request", () => {
    render(<InviteLinkDialog link={link} onClose={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    // The site and path stay readable; only the token's middle is elided.
    expect(within(dialog).getByText(`http://localhost:5173/invite/${TOKEN.slice(0, 6)}…${TOKEN.slice(-6)}`)).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button", { name: "Copy link" })[0]).toHaveFocus();
    const field = screen.getByRole("textbox", { name: "One-time invite link" });
    expect(field).toHaveClass("signal-visually-hidden");
    fireEvent.click(within(dialog).getByRole("button", { name: "Show the whole link" }));
    expect(field).not.toHaveClass("signal-visually-hidden");
    expect(field).toHaveValue(link.url);
  });

  it("moves focus to the closing choice when the warning replaces Done", () => {
    render(<InviteLinkDialog link={link} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("button", { name: "Close without copying" })).toHaveFocus();
  });

  it("counts copying by keyboard as copying", () => {
    const onClose = vi.fn();
    render(<InviteLinkDialog link={link} onClose={onClose} />);
    fireEvent.copy(screen.getByRole("textbox", { name: "One-time invite link" }));
    expect(screen.getByText("Link copied.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("warns before closing when the link was not copied", () => {
    const onClose = vi.fn();
    render(<InviteLinkDialog link={{ ...link, reissued: true }} onClose={onClose} />);
    expect(screen.getByText("The earlier link for Prof. Ana Cruz no longer works.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("You have not copied the link")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close without copying" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("drops the link from the Panel page once its dialog closes", async () => {
    const overview = { items: [{ group_id: 1, group_name: "Group Alpha", panelists: [], latest_check: null }], total: 1, page: 1, page_size: 200 };
    const panelist = { id: 9, email: "cruz@example.edu", display_name: "Prof. Ana Cruz", created_at: "2026-11-28T00:00:00Z", deactivated_at: null, has_password: false, invite_state: "pending", invite_expires_at: "2026-12-01T00:00:00Z" };
    const { fetcher, requests } = routeFetch({
      "/panel-overview": overview,
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "POST /panelists": [201, { panelist, invite_url: link.url, invite_expires_at: link.expiresAt }],
    });
    vi.stubGlobal("fetch", fetcher);
    const queryClient = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Invite panelist" }));
    const dialog = await screen.findByRole("dialog", { name: "Invite panelist" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Prof. Ana Cruz" } });
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "cruz@example.edu" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create invite" }));
    const linkDialog = await screen.findByRole("dialog", { name: "Invite link for Prof. Ana Cruz" });
    // The link uses the address the instructor is on, not the server's configured host.
    expect(within(linkDialog).getByRole("textbox", { name: "One-time invite link" })).toHaveValue(`${window.location.origin}/invite/${TOKEN}`);
    expect(requests.find((request) => request.method === "POST")?.body).toEqual({ display_name: "Prof. Ana Cruz", email: "cruz@example.edu" });
    expect(window.location.href).not.toContain(TOKEN);
    fireEvent.click(within(linkDialog).getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Close without copying" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(setItem).not.toHaveBeenCalled();
    await waitFor(() => expect(cachedText(queryClient)).not.toContain(TOKEN));
  });

  it("keeps a failed group assignment on the page with a retry", async () => {
    const overview = { items: [{ group_id: 1, group_name: "Group Alpha", panelists: [], latest_check: null }], total: 1, page: 1, page_size: 200 };
    const panelist = { id: 9, email: "cruz@example.edu", display_name: "Prof. Ana Cruz", created_at: "2026-11-28T00:00:00Z", deactivated_at: null, has_password: false, invite_state: "pending", invite_expires_at: "2026-12-01T00:00:00Z" };
    let attempts = 0;
    const { fetcher, requests } = routeFetch({
      "/panel-overview": overview,
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "POST /panelists": [201, { panelist, invite_url: link.url, invite_expires_at: link.expiresAt }],
      "PUT /groups/1/panel": () => (++attempts === 1 ? apiError(503, "internal", "The panel could not be saved.") : { group_id: 1, group_name: "Group Alpha", panelists: [] }),
    });
    vi.stubGlobal("fetch", fetcher);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Invite panelist" }));
    const dialog = await screen.findByRole("dialog", { name: "Invite panelist" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Prof. Ana Cruz" } });
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "cruz@example.edu" } });
    fireEvent.change(within(dialog).getByLabelText("Assign to group (optional)"), { target: { value: "1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create invite" }));
    const linkDialog = await screen.findByRole("dialog", { name: "Invite link for Prof. Ana Cruz" });
    fireEvent.copy(within(linkDialog).getByRole("textbox", { name: "One-time invite link" }));
    fireEvent.click(within(linkDialog).getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Prof. Ana Cruz was invited, but was not added to Group Alpha")).toBeInTheDocument();
    expect(screen.getByText("The panel could not be saved.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Prof. Ana Cruz to Group Alpha again" }));
    expect(await screen.findByText("Prof. Ana Cruz was added to Group Alpha.")).toBeInTheDocument();
    expect(requests.filter((request) => request.method === "PUT").map((request) => request.body)).toEqual([{ panelist_ids: [9] }, { panelist_ids: [9] }]);
  });

  it("lists every check of a group that has sheets, with counts and its comparison", async () => {
    const overview = { items: [{ group_id: 1, group_name: "Group Alpha", panelists: [{ panelist_id: 9, display_name: "Prof. Ana Cruz", deactivated_at: null }],
      latest_check: { check_run_id: 3, finished_at: "2026-11-28T00:00:00Z", sheets: [{ panelist_id: 9, state: "not_started" }] } }], total: 1, page: 1, page_size: 200 };
    const panelist = (state: string, sheet: number | null) => ({ panelist_id: 9, display_name: "Prof. Ana Cruz", on_panel: true, sheet_id: sheet, state, revision: 1, submitted_at: null });
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": overview,
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [
        { id: 3, status: "done", finished_at: "2026-11-28T00:00:00Z" },
        { id: 2, status: "done", finished_at: "2026-11-27T00:00:00Z" },
        { id: 1, status: "done", finished_at: "2026-11-26T00:00:00Z" },
      ],
      "/check-runs/3/panel": { check_run_id: 3, group_id: 1, group_name: "Group Alpha", disagreement_spread_fraction: 0.25, panelists: [panelist("not_started", null)], sections: [] },
      "/check-runs/2/panel": { check_run_id: 2, group_id: 1, group_name: "Group Alpha", disagreement_spread_fraction: 0.25, panelists: [panelist("submitted", 7)], sections: [] },
      "/check-runs/1/panel": { check_run_id: 1, group_id: 1, group_name: "Group Alpha", disagreement_spread_fraction: 0.25, panelists: [panelist("not_started", null)], sections: [] },
    }).fetcher);
    renderPanel();
    const earlier = await screen.findByRole("link", { name: "Open panel comparison for check 2" });
    expect(earlier).toHaveAttribute("href", "/panel/checks/2");
    expect(earlier.closest("li")).toHaveTextContent("1 of 1 sheet submitted");
    expect(screen.getByRole("link", { name: "Open panel comparison for check 3" }).closest("li")).toHaveTextContent("Check 3 (latest)");
    expect(screen.queryByRole("link", { name: "Open panel comparison for check 1" })).not.toBeInTheDocument();
    // The group's card keeps to three things: who is on the panel (and who
    // chairs it), and the latest check's sheets as a split with its counts in
    // words. The earlier checks are listed in the detail beside it.
    const card = screen.getByText("1 panelist").closest("button") as HTMLElement;
    expect(card).toHaveAttribute("aria-current", "true");
    expect(within(card).getByText("No chair yet")).toBeInTheDocument();
    expect(within(card).queryByText(/earlier check/)).not.toBeInTheDocument();
    expect(card).toHaveTextContent(/0 submitted.*0 started.*1 not started/);
  });

  it("lists the ungrouped bucket last as No group, and names it for what it holds on the Panelists tab", async () => {
    const panelist = { id: 9, email: "cruz@example.edu", display_name: "Prof. Ana Cruz", created_at: "2026-11-28T00:00:00Z", deactivated_at: null, has_password: true, invite_state: "accepted", invite_expires_at: null };
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": { items: [
        { group_id: 2, group_name: "Group Alpha", panelists: [], latest_check: null },
        { group_id: 1, group_name: "Ungrouped", panelists: [{ panelist_id: 9, display_name: "Prof. Ana Cruz", deactivated_at: null }],
          latest_check: { check_run_id: 3, finished_at: "2026-11-28T00:00:00Z", sheets: [{ panelist_id: 9, state: "draft" }] } },
      ], total: 2, page: 1, page_size: 200 },
      "/panelists": { items: [panelist], total: 1, page: 1, page_size: 200 },
    }).fetcher);
    renderPanel();
    // The bucket is not a group a panel scores, so it comes last even with a sheet still out.
    expect(await screen.findByRole("heading", { level: 2, name: "Group Alpha" })).toBeInTheDocument();
    const cards = screen.getAllByRole("button").filter((button) => button.classList.contains("signal-panel-groups__item"));
    expect(cards.map((card) => card.querySelector(".signal-panel-groups__name")?.textContent)).toEqual(["Group Alpha", "No group"]);
    expect(cards[0]).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("tab", { name: /Panelists/ }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Manuscripts not yet in a group")).toBeInTheDocument();
    expect(within(table).queryByText("No group")).toBeNull();
    expect(screen.queryByText("Ungrouped")).not.toBeInTheDocument();
  });

  it("gives the latest check's row the same counts as the group's sheet bar", async () => {
    // The comparison was read before two panelists were assigned; the group's
    // own summary is current, and the row must not contradict the bar above it.
    const overview = { items: [{ group_id: 1, group_name: "Group Alpha",
      panelists: [{ panelist_id: 9, display_name: "Prof. Ana Cruz", deactivated_at: null }, { panelist_id: 10, display_name: "Dr. Ben Reyes", deactivated_at: null }],
      latest_check: { check_run_id: 7, finished_at: "2026-12-03T00:00:00Z", sheets: [{ panelist_id: 10, state: "reopened" }] } }], total: 1, page: 1, page_size: 200 };
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": overview,
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "/check-runs": [{ id: 7, status: "done", finished_at: "2026-12-03T00:00:00Z" }],
      "/check-runs/7/panel": { check_run_id: 7, group_id: 1, group_name: "Group Alpha", disagreement_spread_fraction: 0.25, panelists: [], sections: [] },
    }).fetcher);
    renderPanel();
    expect(await screen.findByRole("group", { name: "Latest check 7: 0 of 2 sheets submitted" })).toBeInTheDocument();
    const row = screen.getByRole("link", { name: "Open panel comparison for check 7" }).closest("li")!;
    await waitFor(() => expect(row).toHaveTextContent("0 of 2 sheets submitted, 1 started"));
  });

  it("says an invite made without a group put the panelist on no panel, and clears that message on another group", async () => {
    const overview = { items: [
      { group_id: 1, group_name: "Group Alpha", panelists: [], latest_check: null },
      { group_id: 2, group_name: "Group Beta", panelists: [], latest_check: null },
    ], total: 2, page: 1, page_size: 200 };
    const panelist = { id: 9, email: "cruz@example.edu", display_name: "Prof. Ana Cruz", created_at: "2026-11-28T00:00:00Z", deactivated_at: null, has_password: false, invite_state: "pending", invite_expires_at: "2026-12-01T00:00:00Z" };
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": overview,
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "POST /panelists": [201, { panelist, invite_url: link.url, invite_expires_at: link.expiresAt }],
    }).fetcher);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Invite panelist" }));
    const dialog = await screen.findByRole("dialog", { name: "Invite panelist" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Prof. Ana Cruz" } });
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "cruz@example.edu" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create invite" }));
    const linkDialog = await screen.findByRole("dialog", { name: "Invite link for Prof. Ana Cruz" });
    fireEvent.copy(within(linkDialog).getByRole("textbox", { name: "One-time invite link" }));
    fireEvent.click(within(linkDialog).getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Prof. Ana Cruz was invited. They are not on any group's panel yet.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button").find((button) => button.textContent?.includes("Group Beta") && button.classList.contains("signal-panel-groups__item"))!);
    await waitFor(() => expect(screen.queryByText(/Prof\. Ana Cruz was invited/)).not.toBeInTheDocument());
  });

  it("says why no one new can join the No group bucket, and which earlier panelists can still sign in", async () => {
    const account = (id: number, name: string, over: Record<string, unknown>) => ({
      id, email: `p${id}@example.edu`, display_name: name, created_at: "2026-11-28T00:00:00Z", deactivated_at: null,
      has_password: true, invite_state: "accepted", invite_expires_at: null, ...over,
    });
    const bucket = (ids: number[]) => ({ items: [{ group_id: 1, group_name: "Ungrouped",
      panelists: ids.map((id) => ({ panelist_id: id, display_name: `P${id}`, deactivated_at: null })), latest_check: null }], total: 1, page: 1, page_size: 200 });
    const accounts = [
      account(9, "P9", {}),
      account(10, "P10", { has_password: false, invite_state: "expired", invite_expires_at: "2026-11-30T00:00:00Z" }),
      account(11, "P11", { deactivated_at: "2026-12-01T00:00:00Z" }),
    ];
    vi.stubGlobal("fetch", routeFetch({ "/panel-overview": bucket([9, 10, 11]), "/panelists": { items: accounts, total: 3, page: 1, page_size: 200 } }).fetcher);
    renderPanel();
    // An invite not accepted yet and a switched-off account cannot sign in, and are named apart.
    await waitFor(() => expect(screen.getByText(/no one new can be assigned to them here/)).toHaveTextContent(
      "The 3 panelists below were assigned earlier. 1 can sign in and open these score sheets until you remove them. "
      + "1 has not accepted their invite yet, so cannot sign in. 1 is switched off and cannot sign in."));
    expect(screen.queryByRole("button", { name: /Assign panelist/ })).toBeNull();
    cleanup();

    vi.stubGlobal("fetch", routeFetch({ "/panel-overview": bucket([10]), "/panelists": { items: accounts, total: 3, page: 1, page_size: 200 } }).fetcher);
    renderPanel();
    await waitFor(() => expect(screen.getByText(/no one new can be assigned to them here/)).toHaveTextContent(
      "The panelist below was assigned earlier. They have not accepted their invite yet, so they cannot sign in or open these score sheets."));
    cleanup();

    vi.stubGlobal("fetch", routeFetch({ "/panel-overview": bucket([11]), "/panelists": { items: accounts, total: 3, page: 1, page_size: 200 } }).fetcher);
    renderPanel();
    await waitFor(() => expect(screen.getByText(/no one new can be assigned to them here/)).toHaveTextContent(
      "The panelist below was assigned earlier. Their account is switched off, so they cannot sign in or open these score sheets."));
  });

  it("shows an account that has a password as able to sign in, whatever its latest link says", async () => {
    const account = (id: number, name: string, over: Record<string, unknown>) => ({
      id, email: `p${id}@example.edu`, display_name: name, created_at: "2026-11-28T00:00:00Z", deactivated_at: null,
      has_password: true, invite_state: "accepted", invite_expires_at: null, ...over,
    });
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": { items: [{ group_id: 1, group_name: "Group Alpha", panelists: [], latest_check: null }], total: 1, page: 1, page_size: 200 },
      "/panelists": { items: [
        // Signed up, then a reset link was sent and ran out unused.
        account(9, "Prof. Ana Cruz", { invite_state: "expired", invite_expires_at: "2026-11-30T00:00:00Z" }),
        account(10, "Dr. Ben Reyes", { invite_state: "pending", invite_expires_at: "2026-12-09T00:00:00Z" }),
        account(11, "Dr. Carla Lim", { has_password: false, invite_state: "expired", invite_expires_at: "2026-11-30T00:00:00Z" }),
        account(12, "Dr. Dan Sy", { deactivated_at: "2026-12-01T00:00:00Z" }),
      ], total: 4, page: 1, page_size: 200 },
    }).fetcher);
    renderPanel();
    fireEvent.click(await screen.findByRole("tab", { name: /Panelists/ }));
    const table = await screen.findByRole("table");
    const inviteCell = (name: string) => within(table).getByRole("rowheader", { name: new RegExp(name) }).closest("tr")!.querySelectorAll("td")[1] as HTMLElement;
    await waitFor(() => expect(inviteCell("Ana Cruz")).toHaveTextContent("AcceptedCan sign in"));
    expect(inviteCell("Ana Cruz")).not.toHaveTextContent("Expired");
    expect(inviteCell("Ben Reyes")).toHaveTextContent(/^AcceptedCan sign in\. A new link works until/);
    // Only an account that never set a password shows its link as expired.
    expect(inviteCell("Carla Lim")).toHaveTextContent(/^Expired/);
    expect(inviteCell("Dan Sy")).toHaveTextContent("DeactivatedSwitched off, cannot sign in");
  });

  it("never offers the bucket of ungrouped manuscripts as a group to invite into", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": { items: [
        { group_id: 1, group_name: "Ungrouped", panelists: [], latest_check: null },
        { group_id: 2, group_name: "Group Alpha", panelists: [], latest_check: null },
      ], total: 2, page: 1, page_size: 200 },
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
    }).fetcher);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Invite panelist" }));
    const select = within(await screen.findByRole("dialog", { name: "Invite panelist" })).getByLabelText("Assign to group (optional)");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual(["Do not assign a group yet", "Group Alpha"]);
  });

  it("shows the server's email-in-use refusal under the Email field", async () => {
    vi.stubGlobal("fetch", routeFetch({
      "/panel-overview": { items: [], total: 0, page: 1, page_size: 200 },
      "/panelists": { items: [], total: 0, page: 1, page_size: 200 },
      "POST /panelists": apiError(409, "email_in_use", "This email already belongs to an account."),
    }).fetcher);
    renderWithProviders(<PanelPage />, { route: "/panel" });
    fireEvent.click(await screen.findByRole("button", { name: "Invite panelist" }));
    const dialog = await screen.findByRole("dialog", { name: "Invite panelist" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "A" } });
    fireEvent.change(within(dialog).getByLabelText("Email"), { target: { value: "taken@example.edu" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create invite" }));
    expect(await within(dialog).findByText("This email already belongs to an account.")).toBeInTheDocument();
  });
});
