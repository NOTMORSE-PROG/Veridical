// Comments on the manuscript, screen 4w comment layer (V-109; backend V-104).
// One piece of state shared by the manuscript pane (marks, pins, the
// selection popover and area marking) and the Comments rail (the list and
// the composer), for the instructor's review workspace and the panelist's
// score sheet alike. Which comments are listed is the server's rule.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CommentAnchor, CommentOut } from "../../api/types";
import { COMMENT_CONTEXT_CHARS } from "../../config/ui";
import { COMMENT_ROOT_ATTRIBUTE, type SourceCommentLayer } from "../../document/sourceCommentLayer";
import { collapseSpaces, findQuote, type TextMark } from "../../document/textQuote";
import { PdfAreaCapture, PdfCommentMarks } from "./CommentMarks";
import { anchorLocation, authorInitials, byPlace, commentNumbers, pinName, quoteText, selectionRects, WHOLE_PAGE } from "./commentGeometry";
import { SignalIcon } from "../../ui/icons";
import { type CommentAudience, useComments } from "./useComments";

// Where "]" and "[" are allowed to act: the list, the manuscript text, the toolbar.
export const COMMENT_KEY_SCOPE = `[${COMMENT_ROOT_ATTRIBUTE}], [data-comment-rail], [role="group"][aria-label="Comments"]`;

export interface CommentDraft {
  anchor: CommentAnchor;
}

interface SelectionTarget {
  anchor: CommentAnchor;
  // Where the popover sits, in viewport pixels.
  top: number;
  left: number;
}

export interface CommentWorkspace {
  audience: CommentAudience;
  checkRunId: number;
  query: ReturnType<typeof useComments>;
  comments: CommentOut[];
  numbers: ReadonlyMap<number, number>;
  showMarks: boolean;
  setShowMarks: (value: boolean) => void;
  addMode: boolean;
  setAddMode: (value: boolean) => void;
  draft: CommentDraft | null;
  startDraft: (anchor: CommentAnchor) => void;
  cancelDraft: () => void;
  selectedId: number | null;
  /** Selects a comment from its pin: the rail opens and the item takes focus. */
  openFromPin: (id: number) => void;
  /** Picks a comment (its card shows Edit and Delete) without moving the view. */
  select: (id: number) => void;
  /** Scrolls the manuscript to a comment's place and selects it. */
  goToPlace: (id: number) => void;
  /** After a save, the new comment is selected and focused in the rail. */
  saved: (comment: CommentOut) => void;
  focusRequest: number | null;
  clearFocusRequest: () => void;
  announcement: string;
  layer: SourceCommentLayer;
  /** The floating "Comment on selection" control; render it once. */
  selectionPopover: ReactNode;
}

/** The words just before and after a selection inside one paragraph's text,
 * so the same words can be found again. Nothing is returned when the selection
 * does not sit inside the paragraph's own text. */
function surroundingText(range: Range, paragraph: HTMLElement): { prefix?: string; suffix?: string } {
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const text = start?.closest<HTMLElement>("[data-comment-text]");
  if (!text || !paragraph.contains(text) || !text.contains(range.endContainer)) return {};
  const before = document.createRange();
  before.selectNodeContents(text);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.selectNodeContents(text);
  after.setStart(range.endContainer, range.endOffset);
  // Counted in whole characters: cutting between the halves of an emoji
  // would send text the server refuses.
  const prefix = Array.from(collapseSpaces(before.toString())).slice(-COMMENT_CONTEXT_CHARS).join("");
  const suffix = Array.from(collapseSpaces(after.toString())).slice(0, COMMENT_CONTEXT_CHARS).join("");
  return { ...(prefix ? { prefix } : {}), ...(suffix ? { suffix } : {}) };
}

/** The comment place a text selection describes, or null when the selection
 * is not inside a commentable pane or spans nothing. */
export function selectionAnchor(selection: Selection | null): { anchor: CommentAnchor; box: DOMRect } | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!start?.closest(`[${COMMENT_ROOT_ATTRIBUTE}]`)) return null;
  const quote = quoteText(selection.toString());
  if (!quote) return null;
  const box = range.getBoundingClientRect();
  const pageElement = start.closest<HTMLElement>("[data-page]");
  if (pageElement) {
    const page = Number(pageElement.dataset.page);
    const rects = selectionRects(Array.from(range.getClientRects()), pageElement.getBoundingClientRect());
    if (!Number.isInteger(page) || page < 1 || rects.length === 0) return null;
    return { anchor: { kind: "pdf_region", page, rects, quote }, box };
  }
  const paragraphElement = start.closest<HTMLElement>("[data-comment-paragraph]");
  if (paragraphElement) {
    const index = Number(paragraphElement.dataset.commentParagraph);
    if (!Number.isInteger(index) || index < 0) return null;
    return { anchor: { kind: "docx_paragraph", paragraph_index: index, quote, ...surroundingText(range, paragraphElement) }, box };
  }
  return null;
}

export function useCommentWorkspace({ audience, checkRunId, sourceFormat, onShowRail, onShowManuscript }: {
  audience: CommentAudience;
  checkRunId: number;
  sourceFormat: "pdf" | "docx" | "unknown" | undefined;
  onShowRail: () => void;
  onShowManuscript: () => void;
}): CommentWorkspace {
  const query = useComments(audience, checkRunId);
  const comments = useMemo(() => [...(query.data?.items ?? [])].sort(byPlace), [query.data]);
  const numbers = useMemo(() => commentNumbers(comments), [comments]);
  const [showMarks, setShowMarks] = useState(true);
  const [addMode, setAddMode] = useState(false);
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [focusRequest, setFocusRequest] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [selectionTarget, setSelectionTarget] = useState<SelectionTarget | null>(null);
  const callbacks = useRef({ onShowRail, onShowManuscript });
  callbacks.current = { onShowRail, onShowManuscript };

  // Escape leaves area marking.
  useEffect(() => {
    if (!addMode) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setAddMode(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [addMode]);

  // "]" and "[" move to the next and previous comment, in the order they sit
  // on the paper, and say where they landed. They only act while focus is in
  // the comments list, the manuscript text or the comment toolbar, so a
  // single-character shortcut never fires elsewhere on the page. They never
  // change the tab.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.key !== "]" && event.key !== "[") || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target?.closest(COMMENT_KEY_SCOPE) || target.closest("input, textarea, select, [contenteditable='true']")) return;
      if (comments.length === 0) return;
      const at = comments.findIndex((comment) => comment.id === selectedId);
      const step = event.key === "]" ? 1 : -1;
      const next = at < 0 ? (step === 1 ? 0 : comments.length - 1) : (at + step + comments.length) % comments.length;
      const comment = comments[next];
      event.preventDefault();
      setSelectedId(comment.id);
      // From the list the card takes focus; from the paper the focus stays put.
      if (target.closest("[data-comment-rail]")) setFocusRequest(comment.id);
      setAnnouncement(`Comment ${next + 1} of ${comments.length}, ${anchorLocation(comment.anchor).toLowerCase()}.`);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-comment-mark="${comment.id}"]`)?.scrollIntoView({ block: "center" }));
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [comments, selectedId]);

  // A text selection inside the manuscript offers "Comment on selection".
  useEffect(() => {
    let frame = 0;
    function read() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const found = selectionAnchor(window.getSelection());
        setSelectionTarget(found ? { anchor: found.anchor, top: found.box.bottom, left: found.box.right } : null);
      });
    }
    document.addEventListener("selectionchange", read);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", read);
    };
  }, []);

  const startDraft = useCallback((anchor: CommentAnchor) => {
    setDraft({ anchor });
    setAddMode(false);
    setSelectionTarget(null);
    window.getSelection()?.removeAllRanges();
    callbacks.current.onShowRail();
  }, []);

  const openFromPin = useCallback((id: number) => {
    setSelectedId(id);
    setFocusRequest(id);
    callbacks.current.onShowRail();
  }, []);

  const goToPlace = useCallback((id: number) => {
    const comment = comments.find((item) => item.id === id);
    setSelectedId(id);
    setShowMarks(true);
    callbacks.current.onShowManuscript();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-comment-mark="${id}"]`);
      if (!target || !comment) {
        setAnnouncement("This page could not be shown.");
        return;
      }
      target.scrollIntoView({ block: "center" });
      const place = comment.anchor.kind === "docx_paragraph" ? `extracted paragraph ${comment.anchor.paragraph_index + 1}` : `page ${comment.anchor.page}`;
      setAnnouncement(`Showing comment ${numbers.get(id) ?? ""} on ${place}`);
    }));
  }, [comments, numbers]);

  const saved = useCallback((comment: CommentOut) => {
    setDraft(null);
    setSelectedId(comment.id);
    setFocusRequest(comment.id);
    const place = anchorLocation(comment.anchor);
    setAnnouncement(`Comment saved on ${place.charAt(0).toLowerCase()}${place.slice(1)}.`);
  }, []);

  const pdf = sourceFormat === "pdf";
  const layer: SourceCommentLayer = {
    toolbar: (currentPage) => <>
      <button type="button" aria-pressed={showMarks} onClick={() => setShowMarks(!showMarks)}>Show comments</button>
      <button type="button" aria-pressed={addMode} onClick={() => setAddMode(!addMode)}>Add comment</button>
      {pdf && <button type="button" disabled={currentPage === null}
        onClick={() => currentPage !== null && startDraft({ kind: "pdf_region", page: currentPage, rects: [WHOLE_PAGE] })}>
        Comment on this page
      </button>}
    </>,
    statusStrip: addMode ? (
      <p className="signal-comment-strip" role="status">
        {pdf ? "Select text, or click two corners to mark an area. Press Escape to stop."
          : "Select text, or choose Comment beside a paragraph. Press Escape to stop."}
      </p>
    ) : undefined,
    pageOverlay: pdf ? (page) => <>
      <PdfCommentMarks page={page} comments={comments} numbers={numbers} selectedId={selectedId} showMarks={showMarks} onPin={openFromPin} />
      {addMode && <PdfAreaCapture page={page} onArea={(rect) => startDraft({ kind: "pdf_region", page, rects: [rect] })} />}
    </> : undefined,
    paragraphAside: sourceFormat === "docx" ? (position) => {
      const here = comments.filter((comment) => comment.anchor.kind === "docx_paragraph" && comment.anchor.paragraph_index === position);
      return (
        <div className="signal-comment-aside">
          {/* Only while adding: otherwise a button on every paragraph is a Tab stop and noise. */}
          {addMode && <button type="button" className="signal-comment-aside__add" onClick={() => startDraft({ kind: "docx_paragraph", paragraph_index: position })}>
            <SignalIcon name="comment" size={16} /><span className="signal-visually-hidden">Comment on paragraph {position + 1}</span>
          </button>}
          {(showMarks || here.some((comment) => comment.id === selectedId)) && here.map((comment) => (
            <button key={comment.id} type="button" data-comment-mark={comment.id}
              className={comment.id === selectedId ? "signal-comment-pin is-selected" : "signal-comment-pin"}
              aria-pressed={comment.id === selectedId} aria-label={pinName(comment, numbers.get(comment.id) ?? 0)}
              onClick={() => openFromPin(comment.id)}>
              <span aria-hidden="true">{authorInitials(comment.author.display_name)}</span>
            </button>
          ))}
        </div>
      );
    } : undefined,
    textMarks: sourceFormat === "docx" ? (position, text): TextMark[] => comments.flatMap((comment) => {
      const anchor = comment.anchor;
      if (anchor.kind !== "docx_paragraph" || anchor.paragraph_index !== position || !anchor.quote) return [];
      if (!showMarks && comment.id !== selectedId) return [];
      const range = findQuote(text, anchor.quote, anchor.prefix, anchor.suffix);
      return range ? [{ ...range, findingIds: [], commentIds: [comment.id], selected: comment.id === selectedId }] : [];
    }) : undefined,
    paragraphClassName: sourceFormat === "docx" ? (position, marked) => {
      // A comment whose own words are marked needs no outline round the paragraph.
      const here = comments.filter((comment) => comment.anchor.kind === "docx_paragraph" && comment.anchor.paragraph_index === position && !marked.has(comment.id));
      if (here.length === 0) return undefined;
      if (here.some((comment) => comment.id === selectedId)) return "signal-comment-paragraph is-selected";
      return showMarks ? "signal-comment-paragraph" : undefined;
    } : undefined,
  };

  const select = useCallback((id: number) => setSelectedId(id), []);

  const selectionPopover = createPortal(<>
    <div className="signal-theme"><p role="status" aria-live="polite" className="signal-visually-hidden">{announcement}</p></div>
    {selectionTarget && (
    <div className="signal-theme signal-comment-popover" role="group" aria-label="Selected text"
      // A floating control placed at the end of the selection.
      style={{ top: selectionTarget.top, left: selectionTarget.left }}>
      <button type="button" className="signal-button signal-button--secondary"
        // Pressing must not clear the selection before the click lands.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => startDraft(selectionTarget.anchor)}>
        Comment on selection
      </button>
    </div>)}
  </>, document.body);

  return {
    audience, checkRunId, query, comments, numbers, showMarks, setShowMarks, addMode, setAddMode,
    draft, startDraft, cancelDraft: () => setDraft(null), selectedId, openFromPin, select, goToPlace, saved,
    focusRequest, clearFocusRequest: () => setFocusRequest(null), announcement, layer, selectionPopover,
  };
}
