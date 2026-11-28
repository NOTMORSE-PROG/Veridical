// Comments on the manuscript, screen 4w comment layer (V-109; backend V-104).
// One piece of state shared by the manuscript pane (marks, pins, the
// selection popover and area marking) and the Comments rail (the list and
// the composer), for the instructor's review workspace and the panelist's
// score sheet alike. Which comments are listed is the server's rule.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CommentAnchor, CommentOut } from "../../api/types";
import { COMMENT_ROOT_ATTRIBUTE, type SourceCommentLayer } from "../../document/sourceCommentLayer";
import { CountBadge } from "../../ui/StatusChip";
import { PdfAreaCapture, PdfCommentMarks } from "./CommentMarks";
import { anchorLocation, byPlace, commentNumbers, pinName, quoteText, selectionRects, WHOLE_PAGE } from "./commentGeometry";
import { type CommentAudience, useComments } from "./useComments";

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
    return { anchor: { kind: "docx_paragraph", paragraph_index: index, quote }, box };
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
      const place = comment.anchor.kind === "docx_paragraph" ? `paragraph ${comment.anchor.paragraph_index + 1}` : `page ${comment.anchor.page}`;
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
      <button type="button" aria-pressed={showMarks} onClick={() => setShowMarks(!showMarks)}>
        Comments <CountBadge value={comments.length} label={`, ${comments.length} on the paper`} />
      </button>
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
        <div className={addMode ? "signal-comment-aside signal-comment-aside--active" : "signal-comment-aside"}>
          <button type="button" className="signal-comment-aside__add" onClick={() => startDraft({ kind: "docx_paragraph", paragraph_index: position })}>
            Comment<span className="signal-visually-hidden"> on paragraph {position + 1}</span>
          </button>
          {(showMarks || here.some((comment) => comment.id === selectedId)) && here.map((comment) => (
            <button key={comment.id} type="button" data-comment-mark={comment.id}
              className={comment.id === selectedId ? "signal-comment-pin is-selected" : "signal-comment-pin"}
              aria-pressed={comment.id === selectedId} aria-label={pinName(comment, numbers.get(comment.id) ?? 0)}
              onClick={() => openFromPin(comment.id)}>
              <span aria-hidden="true">{numbers.get(comment.id)}</span>
            </button>
          ))}
        </div>
      );
    } : undefined,
    paragraphClassName: sourceFormat === "docx" ? (position) => {
      const here = comments.filter((comment) => comment.anchor.kind === "docx_paragraph" && comment.anchor.paragraph_index === position);
      if (here.length === 0) return undefined;
      if (here.some((comment) => comment.id === selectedId)) return "signal-comment-paragraph is-selected";
      return showMarks ? "signal-comment-paragraph" : undefined;
    } : undefined,
  };

  const selectionPopover = selectionTarget ? createPortal(
    <div className="signal-theme signal-comment-popover" role="group" aria-label="Selected text"
      // A floating control placed at the end of the selection.
      style={{ top: selectionTarget.top, left: selectionTarget.left }}>
      <button type="button" className="signal-button signal-button--secondary"
        // Pressing must not clear the selection before the click lands.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => startDraft(selectionTarget.anchor)}>
        Comment on selection
      </button>
    </div>,
    document.body,
  ) : null;

  return {
    audience, checkRunId, query, comments, numbers, showMarks, setShowMarks, addMode, setAddMode,
    draft, startDraft, cancelDraft: () => setDraft(null), selectedId, openFromPin, goToPlace, saved,
    focusRequest, clearFocusRequest: () => setFocusRequest(null), announcement, layer, selectionPopover,
  };
}
