// Where a comment sits on the manuscript, as the server stores it (V-104):
// a PDF place is one or more boxes in fractions of the upright page (origin
// top-left, x and w of the page width, y and h of its height), so it stays
// in place at any zoom; a Word place is a paragraph number.
import type { CommentAnchor, CommentOut, CommentRect } from "../../api/types";
import { COMMENT_AREA_MIN_FRACTION, COMMENT_QUOTE_MAX_CHARS, COMMENT_RECTS_MAX } from "../../config/ui";

export interface PagePoint {
  x: number;
  y: number;
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** A box in fractions of the page, cut to the page's edges. Null when nothing
 * of it is on the page. */
export function toPageRect(box: Box, page: Box): CommentRect | null {
  if (page.width <= 0 || page.height <= 0) return null;
  const x0 = clamp((box.left - page.left) / page.width);
  const y0 = clamp((box.top - page.top) / page.height);
  const x1 = clamp((box.left + box.width - page.left) / page.width);
  const y1 = clamp((box.top + box.height - page.top) / page.height);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return { x: round(x0), y: round(y0), w: round(x1 - x0), h: round(y1 - y0) };
}

function sameLine(a: CommentRect, b: CommentRect): boolean {
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return overlap > Math.min(a.h, b.h) / 2;
}

function union(a: CommentRect, b: CommentRect): CommentRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: round(Math.max(a.x + a.w, b.x + b.w) - x), h: round(Math.max(a.y + a.h, b.y + b.h) - y) };
}

/**
 * One box per line of a text selection. The browser reports a box per text
 * run, often several per line and some of zero size; runs on the same line
 * are joined. Boxes are ordered top to bottom, as the server stores them.
 * Past the server's box limit the whole selection becomes one box.
 */
export function selectionRects(clientRects: Iterable<Box>, page: Box): CommentRect[] {
  const lines: CommentRect[] = [];
  for (const box of clientRects) {
    if (box.width <= 0 || box.height <= 0) continue;
    const rect = toPageRect(box, page);
    if (!rect) continue;
    const line = lines.findIndex((existing) => sameLine(existing, rect));
    if (line >= 0) lines[line] = union(lines[line], rect);
    else lines.push(rect);
  }
  lines.sort((a, b) => a.y - b.y || a.x - b.x);
  if (lines.length > COMMENT_RECTS_MAX) return [lines.reduce(union)];
  return lines;
}

/** A point of the page in fractions, from a pointer position. */
export function pagePoint(clientX: number, clientY: number, page: Box): PagePoint {
  return { x: clamp((clientX - page.left) / page.width), y: clamp((clientY - page.top) / page.height) };
}

/** The area between two corners, or null when it is too small to be meant. */
export function areaRect(a: PagePoint, b: PagePoint): CommentRect | null {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x);
  const h = Math.abs(a.y - b.y);
  if (w < COMMENT_AREA_MIN_FRACTION || h < COMMENT_AREA_MIN_FRACTION) return null;
  return { x: round(x), y: round(y), w: round(w), h: round(h) };
}

/** A comment about the page as a whole: the full page, with no quote. */
export const WHOLE_PAGE: CommentRect = { x: 0, y: 0, w: 1, h: 1 };

export function isWholePage(anchor: CommentAnchor): boolean {
  return anchor.kind === "pdf_region" && !anchor.quote && anchor.rects.length === 1
    && anchor.rects[0].x <= 0 && anchor.rects[0].y <= 0 && anchor.rects[0].w >= 1 && anchor.rects[0].h >= 1;
}

/** Selected text as a quote: spaces and line breaks collapsed, cut to the
 * server's limit. */
export function quoteText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, COMMENT_QUOTE_MAX_CHARS);
}

/** "Page 3", "Page 12, marked area" or "Extracted paragraph 48". Word
 * paragraphs are numbered from 1, the same number the findings and the
 * document view print. */
export function anchorLocation(anchor: CommentAnchor): string {
  if (anchor.kind === "docx_paragraph") return `Extracted paragraph ${anchor.paragraph_index + 1}`;
  if (anchor.quote || isWholePage(anchor)) return `Page ${anchor.page}`;
  return `Page ${anchor.page}, marked area`;
}

/** The place in the order a reader meets it: page, then height on the page. */
function placeKey(comment: CommentOut): [number, number] {
  const anchor = comment.anchor;
  if (anchor.kind === "docx_paragraph") return [anchor.paragraph_index, 0];
  return [anchor.page, anchor.rects[0]?.y ?? 0];
}

export function byPlace(a: CommentOut, b: CommentOut): number {
  const [pageA, yA] = placeKey(a);
  const [pageB, yB] = placeKey(b);
  return pageA - pageB || yA - yB || a.id - b.id;
}

export function byNewest(a: CommentOut, b: CommentOut): number {
  return b.created_at.localeCompare(a.created_at) || b.id - a.id;
}

/** Pin numbers follow the place order, so a pin and its list item always
 * carry the same number whatever order the list is shown in. */
export function commentNumbers(comments: readonly CommentOut[]): ReadonlyMap<number, number> {
  return new Map([...comments].sort(byPlace).map((comment, index) => [comment.id, index + 1]));
}

/** Up to two capital letters from a name, for a pin: "Ana Reyes" is "AR". */
export function authorInitials(name: string): string {
  const words = name.replace(/^(?:dr|prof|mr|mrs|ms)\.?\s+/i, "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? [words[0]] : [words[0], words[words.length - 1]];
  return letters.map((word) => Array.from(word)[0].toUpperCase()).join("");
}

/** The accessible name of a pin: "Comment 3 by Prof. Reyes, page 12". */
export function pinName(comment: CommentOut, number: number): string {
  const place = comment.anchor.kind === "docx_paragraph" ? `extracted paragraph ${comment.anchor.paragraph_index + 1}` : `page ${comment.anchor.page}`;
  return `Comment ${number} by ${comment.is_mine ? "you" : comment.author.display_name}, ${place}`;
}
