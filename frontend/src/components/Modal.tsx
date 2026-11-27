// A real modal (BUG-020, V-055): the shipped version of this component
// had `position: static`, no focus trap (Tab ejected to <body>), Escape
// did nothing, and no aria-modal/aria-labelledby — a component NAMED
// Modal that wasn't actually one. Built from the WAI-ARIA APG Dialog
// (Modal) pattern (w3.org/WAI/ARIA/apg/patterns/dialog-modal/),
// reimplemented with VERIDICAL's own tokens.
import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { cx } from "../ui/cx";
import { useInertBackground } from "../ui/useInertBackground";
import { registerTaskModal } from "../ui/modalActivity";

interface ModalProps {
  title: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  onClose?: () => void;
  className?: string;
  // Substantial tasks opt into the wide dialog token; short confirmations
  // keep the regular dialog token. Both widths retain their viewport cap.
  size?: "md" | "lg";
}

// BUG-188 finding: `<summary>` is natively focusable/tabbable but matched
// none of the patterns below, so a modal containing a `<details>`
// disclosure (Audit's own "Technical record") had its trap compute the
// WRONG "last" element -- Close ended up first AND last, so every Tab
// press wrapped straight back to itself and the disclosure toggle was
// never reachable by keyboard at all.
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function getFocusable(container: HTMLElement): HTMLElement[] {
  // Retained upload context stays mounted while session checks hide and
  // disable it. Those descendants cannot be targets of the dialog trap.
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => element.closest("[hidden], [inert]") === null && !element.matches(":disabled"));
}

// BUG-020: a Tab-based focus trap alone still leaves background content
// reachable by a screen reader's own virtual/browse-mode cursor (which
// doesn't move DOM focus). Portalling to <body> and marking the app root
// `inert` while any modal is open makes the background genuinely
// unreachable by ANY input mode, not just Tab -- the WAI-ARIA APG's own
// Dialog pattern calls this out as part of "modal", not an extra.
// `useInertBackground` itself lives in ./useInertBackground (V-057) so
// the coach-mark tour shares the same open-count, not a second one.

export function ModalBackdrop({ children }: { children: ReactNode }) {
  useInertBackground();
  useEffect(registerTaskModal, []);
  return createPortal(
    <div className="signal-task-sheet-backdrop motion-safe:animate-scrim-in fixed inset-0 z-(--z-modal) flex items-center justify-center bg-scrim p-4">
      {children}
    </div>,
    document.body,
  );
}

export function Modal({ title, children, footer, onClose, size = "md", className }: ModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  // Focus moves into the dialog on open; returns to whatever opened it on
  // close (standing rule, verified mechanically not eyeballed).
  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const [first] = dialog ? getFocusable(dialog) : [];
    (first ?? dialog)?.focus();
    return () => {
      previouslyFocused.current?.focus();
    };
    // BUG-086: `[]` is already the complete, correct array -- the body
    // reads only refs (stable identity, exempt from exhaustive-deps by
    // React's own rule), never a prop or piece of state. The
    // `eslint-disable` this line used to carry suppressed nothing: eslint
    // isn't installed in this project (oxlint is), so no check ever ran
    // against it. Verified manually rather than assumed.
  }, []);

  // Lock background scroll while open (WAI-ARIA APG's own Dialog
  // implementation notes) -- found live, V-055: didn't matter on 4c's
  // short dashboard, but this component is shared with longer screens
  // (4f, 4s) where a scrollable page behind an open modal is a real gap.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Escape closes; Tab/Shift+Tab wraps within the dialog instead of
  // escaping to the page behind it.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (onClose) {
          event.stopPropagation();
          onClose();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = getFocusable(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className={cx(
        "signal-task-sheet motion-safe:animate-dialog-in text-sm",
        size === "lg" ? "signal-task-sheet--large" : "signal-task-sheet--medium",
        className,
      )}
    >
      <div className="signal-task-sheet__header">
        <h2 id={titleId} className="signal-task-sheet__title text-md font-bold text-ink">
          {title}
        </h2>
        <span className="flex-1" />
        {onClose !== undefined && (
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="signal-task-sheet__close flex h-8 w-8 flex-none items-center justify-center rounded-md text-ink-tertiary hover:bg-status-neutral-bg hover:text-ink"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
        )}
      </div>
      <div className="signal-task-sheet__body">{children}</div>
      {footer !== undefined && <div className="signal-task-sheet__footer">{footer}</div>}
    </div>
  );
}
