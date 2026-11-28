// What the manuscript panes accept from a comment layer (V-109). The panes
// know nothing about comments: they render what this hands them at three
// places (the toolbar, each PDF page, each Word paragraph) and mark their
// scrolling region so a text selection inside it can be found.
import type { ReactNode } from "react";

export interface SourceCommentLayer {
  /** Controls for the toolbar. `currentPage` is the PDF page in view; null for Word. */
  toolbar: (currentPage: number | null) => ReactNode;
  /** A line under the toolbar while marking an area. */
  statusStrip?: ReactNode;
  /** Drawn over one PDF page, sized to it. */
  pageOverlay?: (page: number) => ReactNode;
  /** Shown beside one Word paragraph (its "Comment" control and pins). */
  paragraphAside?: (position: number) => ReactNode;
  /** An extra class for a Word paragraph that carries a comment. */
  paragraphClassName?: (position: number) => string | undefined;
}

/** The attribute on a pane's scrolling region that holds comment places. */
export const COMMENT_ROOT_ATTRIBUTE = "data-comment-root";
