import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CommentOut } from "../../api/types";
import { DocxPane } from "../../document/DocxPane";
import { renderWithProviders } from "../../test/renderWithProviders";
import { routeFetch } from "../../test/routeFetch";
import { PdfAreaCapture } from "./CommentMarks";
import { anchorLocation, areaRect, commentNumbers, isWholePage, pinName, quoteText, selectionRects, WHOLE_PAGE } from "./commentGeometry";
import { CommentsRail } from "./CommentsRail";
import { selectionAnchor, useCommentWorkspace } from "./useCommentWorkspace";
import type { CommentAudience } from "./useComments";

const PAGE = { left: 100, top: 50, width: 400, height: 800 };

function comment(id: number, over: Partial<CommentOut> = {}): CommentOut {
  return {
    id, check_run_id: 5, author: { id: 9, display_name: "Prof. Ana Cruz", role: "panelist" }, is_mine: false,
    page: 3, anchor: { kind: "pdf_region", page: 3, rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.02 }], quote: "the system was evaluated" },
    quote_verified: true, body: "Which characteristics were measured?", created_at: "2026-11-27T02:00:00Z", edited_at: null, edited: false, ...over,
  };
}

describe("comment places (V-109)", () => {
  it("turns a selection's boxes into one box per line, in fractions of the page", () => {
    const rects = selectionRects([
      { left: 140, top: 210, width: 100, height: 16 },
      { left: 240, top: 211, width: 60, height: 15 },
      { left: 140, top: 230, width: 0, height: 16 },
      { left: 140, top: 250, width: 200, height: 16 },
    ], PAGE);
    expect(rects).toEqual([
      { x: 0.1, y: 0.2, w: 0.4, h: 0.02 },
      { x: 0.1, y: 0.25, w: 0.5, h: 0.02 },
    ]);
  });

  it("cuts a box to the page and drops one that lies outside it", () => {
    expect(selectionRects([{ left: 450, top: 40, width: 100, height: 20 }], PAGE)).toEqual([{ x: 0.875, y: 0, w: 0.125, h: 0.0125 }]);
    expect(selectionRects([{ left: 600, top: 60, width: 50, height: 10 }], PAGE)).toEqual([]);
  });

  it("reads an area from two corners in either order and ignores a stray click", () => {
    expect(areaRect({ x: 0.6, y: 0.5 }, { x: 0.2, y: 0.3 })).toEqual({ x: 0.2, y: 0.3, w: 0.4, h: 0.2 });
    expect(areaRect({ x: 0.2, y: 0.3 }, { x: 0.205, y: 0.31 })).toBeNull();
  });

  it("names places and pins the way the rail and the page print them", () => {
    expect(anchorLocation(comment(1).anchor)).toBe("Page 3");
    expect(anchorLocation({ kind: "pdf_region", page: 12, rects: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] })).toBe("Page 12, marked area");
    expect(anchorLocation({ kind: "docx_paragraph", paragraph_index: 47 })).toBe("Paragraph 48");
    expect(isWholePage({ kind: "pdf_region", page: 2, rects: [WHOLE_PAGE] })).toBe(true);
    expect(pinName(comment(1), 3)).toBe("Comment 3 by Prof. Ana Cruz, page 3");
    expect(pinName(comment(1, { is_mine: true }), 1)).toBe("Comment 1 by you, page 3");
    expect(quoteText("  the   system\nwas ")).toBe("the system was");
    const numbers = commentNumbers([comment(2, { anchor: { kind: "pdf_region", page: 5, rects: [WHOLE_PAGE] } }), comment(1)]);
    expect([numbers.get(1), numbers.get(2)]).toEqual([1, 2]);
  });

  it("reads a text selection inside the manuscript as a page place with its quote", () => {
    document.body.innerHTML = `<div data-comment-root><section data-page="3"><span id="t">the system was evaluated</span></section></div>`;
    const page = document.querySelector("section")!;
    page.getBoundingClientRect = () => ({ ...PAGE, right: 500, bottom: 850, x: 100, y: 50, toJSON: () => ({}) });
    const text = document.getElementById("t")!.firstChild!;
    const range = {
      startContainer: text, getBoundingClientRect: () => ({ right: 300, bottom: 226 }),
      getClientRects: () => [{ left: 140, top: 210, width: 100, height: 16 }],
    };
    const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => range, toString: () => "the system was evaluated" } as unknown as Selection;
    expect(selectionAnchor(selection)?.anchor).toEqual({ kind: "pdf_region", page: 3, rects: [{ x: 0.1, y: 0.2, w: 0.25, h: 0.02 }], quote: "the system was evaluated" });
    document.body.innerHTML = `<div><section data-page="3"><span id="t">outside</span></section></div>`;
    const outside = { ...range, startContainer: document.getElementById("t")!.firstChild! };
    expect(selectionAnchor({ ...selection, getRangeAt: () => outside } as unknown as Selection)).toBeNull();
    document.body.innerHTML = "";
  });

  it("marks an area with two clicks, without dragging", () => {
    const onArea = vi.fn();
    const { container } = render(<PdfAreaCapture page={2} onArea={onArea} />);
    const layer = container.querySelector<HTMLElement>("[data-page-capture]")!;
    layer.getBoundingClientRect = () => ({ ...PAGE, right: 500, bottom: 850, x: 100, y: 50, toJSON: () => ({}) });
    fireEvent.pointerDown(layer, { clientX: 140, clientY: 210, button: 0, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 140, clientY: 210, pointerId: 1 });
    expect(onArea).not.toHaveBeenCalled();
    fireEvent.pointerDown(layer, { clientX: 340, clientY: 450, button: 0, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 340, clientY: 450, pointerId: 1 });
    expect(onArea).toHaveBeenCalledWith({ x: 0.1, y: 0.2, w: 0.5, h: 0.3 });
  });

  it("marks an area by pressing, dragging and releasing", () => {
    const onArea = vi.fn();
    const { container } = render(<PdfAreaCapture page={2} onArea={onArea} />);
    const layer = container.querySelector<HTMLElement>("[data-page-capture]")!;
    layer.getBoundingClientRect = () => ({ ...PAGE, right: 500, bottom: 850, x: 100, y: 50, toJSON: () => ({}) });
    fireEvent.pointerDown(layer, { clientX: 140, clientY: 210, button: 0, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 240, clientY: 330, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 340, clientY: 450, pointerId: 1 });
    expect(onArea).toHaveBeenCalledWith({ x: 0.1, y: 0.2, w: 0.5, h: 0.3 });
  });
});

function Rail({ audience, initialAuthorId }: { audience: CommentAudience; initialAuthorId?: number }) {
  const workspace = useCommentWorkspace({ audience, checkRunId: 5, sourceFormat: "pdf", onShowRail: () => undefined, onShowManuscript: () => undefined });
  return <CommentsRail workspace={workspace} initialAuthorId={initialAuthorId} />;
}

function DocxWithComments() {
  const workspace = useCommentWorkspace({ audience: "panelist", checkRunId: 5, sourceFormat: "docx", onShowRail: () => undefined, onShowManuscript: () => undefined });
  return <>
    <DocxPane paragraphs={[{ paragraph: 0, text: "Introduction", heading_level: 1 }, { paragraph: 1, text: "The system was evaluated.", heading_level: null }]}
      paragraphsPending={false} paragraphsError={false} onRetry={() => undefined} regions={[]} flags={[]} selectedFlagId={null}
      onSelectFlag={() => undefined} isVisible commentLayer={workspace.layer} />
    <CommentsRail workspace={workspace} />
  </>;
}

describe("comments rail (V-109)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("renders bodies as plain text and an unverified quote as the commenter's marking", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/check-runs/5/comments": { items: [
      comment(1, { body: "<img src=x onerror=alert(1)> **bold**" }),
      comment(2, { quote_verified: false, anchor: { kind: "pdf_region", page: 4, rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }], quote: "text that is not there" } }),
    ], total: 2, page: 1, page_size: 200 } }).fetcher);
    renderWithProviders(<Rail audience="instructor" />);
    expect(await screen.findByText("<img src=x onerror=alert(1)> **bold**")).toBeInTheDocument();
    expect(document.querySelector(".signal-comments-rail img")).toBeNull();
    expect(screen.getByText("Text the commenter marked (not found in the manuscript text)")).toBeInTheDocument();
    expect(screen.getByText("text that is not there").tagName).toBe("P");
    expect(screen.getByText("Selected text")).toBeInTheDocument();
  });

  it("lets the instructor delete anyone's comment after confirming, but edit only their own", async () => {
    const { fetcher, requests } = routeFetch({
      "/check-runs/5/comments": { items: [comment(1), comment(2, { is_mine: true, author: { id: 1, display_name: "Demo Instructor", role: "instructor" }, edited: true })], total: 2, page: 1, page_size: 200 },
      "DELETE /check-runs/5/comments/1": [204, null],
    });
    vi.stubGlobal("fetch", fetcher);
    renderWithProviders(<Rail audience="instructor" />);
    const others = await screen.findByRole("listitem", { name: /Comment 1, Page 3, by Prof. Ana Cruz/ });
    expect(within(others).queryByRole("button", { name: "Edit comment 1" })).not.toBeInTheDocument();
    const mine = screen.getByRole("listitem", { name: /by You/ });
    expect(within(mine).getByRole("button", { name: "Edit comment 2" })).toBeInTheDocument();
    expect(within(mine).getByText(/edited/)).toBeInTheDocument();
    fireEvent.click(within(others).getByRole("button", { name: "Delete comment 1" }));
    expect(within(others).getByText("Delete this comment by Prof. Ana Cruz?")).toBeInTheDocument();
    expect(requests.some((request) => request.method === "DELETE")).toBe(false);
    fireEvent.click(within(others).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(requests.some((request) => request.method === "DELETE" && request.path === "/check-runs/5/comments/1")).toBe(true));
  });

  it("opens filtered to one author when a link asks for them, and the filter still changes", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/check-runs/5/comments": { items: [
      comment(1),
      comment(2, { author: { id: 12, display_name: "Prof. Ben Santos", role: "panelist" } }),
    ], total: 2, page: 1, page_size: 200 } }).fetcher);
    renderWithProviders(<Rail audience="instructor" initialAuthorId={12} />);
    expect(await screen.findByRole("listitem", { name: /by Prof. Ben Santos/ })).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /by Prof. Ana Cruz/ })).toBeNull();
    expect(screen.getByLabelText("Show")).toHaveValue("Prof. Ben Santos");
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "everyone" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("offers a panelist no author filter: they only ever see their own comments", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/check-runs/5/comments": { items: [comment(1, { is_mine: true })], total: 1, page: 1, page_size: 200 } }).fetcher);
    renderWithProviders(<Rail audience="panelist" />);
    await screen.findByRole("listitem", { name: /by You/ });
    expect(screen.queryByLabelText("Show")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit comment 1" })).toBeInTheDocument();
  });

  it("comments on a Word paragraph from its Comment control", async () => {
    const saved = comment(4, { is_mine: true, page: null, anchor: { kind: "docx_paragraph", paragraph_index: 1 }, quote_verified: false, body: "Name the instrument." });
    const { fetcher, requests } = routeFetch({
      "/panel/check-runs/5/comments": { items: [], total: 0, page: 1, page_size: 200 },
      "POST /panel/check-runs/5/comments": [201, saved],
    });
    vi.stubGlobal("fetch", fetcher);
    renderWithProviders(<DocxWithComments />);
    expect(await screen.findByText("No comments yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Comment\s*on paragraph 2/ }));
    const composer = await screen.findByRole("region", { name: "New comment" });
    expect(within(composer).getAllByText("Paragraph 2")).toHaveLength(1);
    expect(within(composer).getByText("About the whole paragraph.")).toBeInTheDocument();
    expect(within(composer).getByLabelText("Comment")).toHaveFocus();
    fireEvent.change(within(composer).getByLabelText("Comment"), { target: { value: "Name the instrument." } });
    fireEvent.click(within(composer).getByRole("button", { name: "Save comment" }));
    await waitFor(() => expect(requests.find((request) => request.method === "POST")?.body).toEqual({
      anchor: { kind: "docx_paragraph", paragraph_index: 1 }, body: "Name the instrument.",
    }));
  });

  it("asks before discarding a typed comment", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/panel/check-runs/5/comments": { items: [], total: 0, page: 1, page_size: 200 } }).fetcher);
    renderWithProviders(<DocxWithComments />);
    fireEvent.click(await screen.findByRole("button", { name: /Comment\s*on paragraph 1/ }));
    const composer = await screen.findByRole("region", { name: "New comment" });
    fireEvent.change(within(composer).getByLabelText("Comment"), { target: { value: "Half a thought" } });
    fireEvent.click(within(composer).getByRole("button", { name: "Cancel" }));
    expect(within(composer).getByText("Discard this comment?")).toBeInTheDocument();
    fireEvent.click(within(composer).getByRole("button", { name: "Keep writing" }));
    expect(within(composer).getByLabelText("Comment")).toHaveValue("Half a thought");
  });
});
