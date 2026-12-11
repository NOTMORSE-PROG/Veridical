// Comment marks on one PDF page and the area-marking layer (V-109, 4w).
// Places are fractions of the page, so marks are positioned in percentages
// of the page box and stay put at every zoom. Comment marks differ from
// evidence marks in shape and colour: a blue tint and a round pin with the
// author's initials, against the evidence's yellow fill and square numbered
// marker.
import { type PointerEvent, useRef, useState } from "react";
import type { CommentOut, CommentRect } from "../../api/types";
import { COMMENT_DRAG_THRESHOLD_PX } from "../../config/ui";
import { areaRect, authorInitials, isWholePage, pagePoint, pinName, type PagePoint } from "./commentGeometry";

function percent(rect: CommentRect) {
  return { left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` };
}

export function PdfCommentMarks({ page, comments, numbers, selectedId, showMarks, onPin }: {
  page: number;
  comments: readonly CommentOut[];
  numbers: ReadonlyMap<number, number>;
  selectedId: number | null;
  showMarks: boolean;
  onPin: (id: number) => void;
}) {
  // Hidden marks still show the one comment the person asked to see.
  const here = comments.filter((comment) => comment.anchor.kind === "pdf_region" && comment.anchor.page === page
    && (showMarks || comment.id === selectedId));
  if (here.length === 0) return null;
  return (
    <div className="signal-comment-layer">
      {here.map((comment) => {
        if (comment.anchor.kind !== "pdf_region") return null;
        const selected = comment.id === selectedId;
        const whole = isWholePage(comment.anchor);
        const first = comment.anchor.rects[0];
        const number = numbers.get(comment.id) ?? 0;
        return (
          <div key={comment.id} className={selected ? "signal-comment-place is-selected" : "signal-comment-place"}>
            {!whole && comment.anchor.rects.map((rect, index) => (
              <span key={index} aria-hidden="true" className="signal-comment-mark" style={percent(rect)} />
            ))}
            <button
              type="button"
              data-comment-mark={comment.id}
              className={`signal-comment-pin signal-comment-pin--page${whole ? " signal-comment-pin--top" : ""}${selected ? " is-selected" : ""}`}
              style={{ top: `${(whole ? 0 : first.y) * 100}%` }}
              aria-pressed={selected}
              aria-label={pinName(comment, number)}
              onClick={() => onPin(comment.id)}
            >
              <span aria-hidden="true">{authorInitials(comment.author.display_name)}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Marking an area: click one corner then the opposite corner, or press, drag
 * and release. The two-click way is the single-pointer alternative to the
 * drag (WCAG 2.5.7); "Comment on this page" in the toolbar is the keyboard
 * way.
 */
export function PdfAreaCapture({ page, onArea }: { page: number; onArea: (rect: CommentRect) => void }) {
  const layerRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ point: PagePoint; clientX: number; clientY: number; dragging: boolean } | null>(null);
  const [corner, setCorner] = useState<PagePoint | null>(null);
  const [preview, setPreview] = useState<CommentRect | null>(null);

  function point(event: PointerEvent<HTMLDivElement>): PagePoint | null {
    const box = layerRef.current?.getBoundingClientRect();
    return box && box.width > 0 && box.height > 0 ? pagePoint(event.clientX, event.clientY, box) : null;
  }

  function finish(a: PagePoint, b: PagePoint) {
    setCorner(null);
    setPreview(null);
    const rect = areaRect(a, b);
    if (rect) onArea(rect);
  }

  return (
    <div
      ref={layerRef}
      className="signal-comment-capture"
      aria-hidden="true"
      data-page-capture={page}
      onPointerDown={(event) => {
        const at = point(event);
        if (!at || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        press.current = { point: at, clientX: event.clientX, clientY: event.clientY, dragging: false };
      }}
      onPointerMove={(event) => {
        const at = point(event);
        if (!at) return;
        const pressed = press.current;
        if (pressed) {
          const moved = Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY);
          if (moved >= COMMENT_DRAG_THRESHOLD_PX) pressed.dragging = true;
          if (pressed.dragging) setPreview(areaRect(pressed.point, at));
        } else if (corner) {
          setPreview(areaRect(corner, at));
        }
      }}
      onPointerUp={(event) => {
        const at = point(event);
        const pressed = press.current;
        press.current = null;
        if (!at || !pressed) return;
        if (pressed.dragging) finish(pressed.point, at);
        else if (corner) finish(corner, at);
        else setCorner(at);
      }}
      onPointerCancel={() => {
        press.current = null;
        setPreview(null);
      }}
    >
      {corner && !preview && <span className="signal-comment-corner" style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }} />}
      {preview && <span className="signal-comment-mark signal-comment-mark--pending" style={percent(preview)} />}
    </div>
  );
}
