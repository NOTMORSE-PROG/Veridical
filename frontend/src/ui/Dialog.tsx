// The one modal of the signed-in product. Every confirm, task form and
// workbench overlay is this component in one of three sizes, so headers,
// close controls, focus handling and button rows cannot drift apart.
import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "./Button";
import { cx } from "./cx";
import { registerTaskModal } from "./modalActivity";
import { useInertBackground } from "./useInertBackground";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
const FIELD = "input:not([type='hidden']), select, textarea";

export type DialogSize = "md" | "lg" | "xl";
// "start" is the full-height panel at the inline start that holds the
// navigation when the window is too narrow for the side column.
export type DialogPlacement = "center" | "start";
// Where focus lands on open: the first field of a form, the title of long
// or structured content, or the action that keeps things as they are when
// the dialog confirms something destructive.
export type DialogInitialFocus = "first-field" | "title" | "safe-action";

function focusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(available);
}

function available(target: HTMLElement | null): target is HTMLElement {
  if (!target?.isConnected || target === document.body || target === document.documentElement
    || target.matches(":disabled") || target.closest("[inert], [hidden], [aria-hidden='true']")) return false;
  for (let node: HTMLElement | null = target; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (node.tagName === "DETAILS" && !node.hasAttribute("open")
      && !node.querySelector(":scope > summary")?.contains(target)) return false;
  }
  return true;
}

function focusTarget(target: HTMLElement | null): boolean {
  if (!available(target)) return false;
  target.focus();
  return document.activeElement === target;
}

export function Dialog({
  title,
  children,
  actions,
  footerNote,
  stepper,
  onClose,
  size = "md",
  placement = "center",
  className,
  returnFocusTarget,
  shouldRestoreFocus,
  fallbackFocusRef,
  closeButtonRef,
  closeLabel = "Close",
  initialFocus,
}: {
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  // A short line at the start of the footer, beside the buttons.
  footerNote?: ReactNode;
  // A process stepper shown above the body of a multi-step task.
  stepper?: ReactNode;
  onClose?: () => void;
  size?: DialogSize;
  placement?: DialogPlacement;
  className?: string;
  // Null preserves the captured trigger. Callers can supply a workflow
  // continuation and a persistent fallback without changing other dialogs.
  returnFocusTarget?: () => HTMLElement | null;
  // An accepted caller may retire restoration after a newer workflow handoff.
  shouldRestoreFocus?: () => boolean;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  closeButtonRef?: RefObject<HTMLButtonElement | null>;
  closeLabel?: string;
  initialFocus?: DialogInitialFocus;
}) {
  useInertBackground();
  // Optional guidance waits while any dialog is open.
  useEffect(registerTaskModal, []);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const openingFocus = useRef(initialFocus);
  // Capture before the portal commits. A child with `autoFocus` can take
  // focus before effects run; capturing inside the effect would then
  // remember the soon-to-be-unmounted field instead of the trigger.
  const returnTarget = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);
  const returnOptions = useRef({ returnFocusTarget, shouldRestoreFocus, fallback: () => fallbackFocusRef?.current ?? null });
  returnOptions.current.returnFocusTarget = returnFocusTarget;
  returnOptions.current.shouldRestoreFocus = shouldRestoreFocus;
  returnOptions.current.fallback = () => fallbackFocusRef?.current ?? null;

  useEffect(() => {
    const dialog = dialogRef.current;
    const focusReturnTarget = returnTarget.current;
    const options = returnOptions.current;
    // Focus already placed inside (a return to a control in the dialog)
    // stays where it is.
    if (dialog && !dialog.contains(document.activeElement)) {
      const [first] = focusable(dialog);
      const mode = openingFocus.current;
      const field = bodyRef.current
        ? Array.from(bodyRef.current.querySelectorAll<HTMLElement>(FIELD)).find(available)
        : undefined;
      const safe = footerRef.current ? focusable(footerRef.current)[0] : undefined;
      // A caller may mark the one control its content should open on.
      const marked = dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]");
      const target = available(marked) ? marked
        : mode === "title" ? titleRef.current
        : mode === "safe-action" ? safe ?? first
          : mode === "first-field" ? field ?? first
            : first;
      (target ?? dialog).focus();
    }
    // Lock the page behind the dialog. Hiding the scrollbar would widen the
    // page and shift it, so the space the scrollbar took is kept as padding.
    const previousOverflow = document.body.style.overflow;
    const previousPadding = document.body.style.paddingInlineEnd;
    const scrollbar = document.documentElement.clientWidth > 0
      ? window.innerWidth - document.documentElement.clientWidth : 0;
    document.body.style.overflow = "hidden";
    if (scrollbar > 0 && previousOverflow !== "hidden") document.body.style.paddingInlineEnd = `${scrollbar}px`;
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingInlineEnd = previousPadding;
      // The inert-background effect releases first. Preserve a newer route,
      // dialog or deliberate outside focus before attempting either target.
      const active = document.activeElement as HTMLElement | null;
      if (available(active) && !dialog?.contains(active)) return;
      if (options.shouldRestoreFocus && !options.shouldRestoreFocus()) return;
      const preferred = options.returnFocusTarget?.() ?? focusReturnTarget;
      if (!focusTarget(preferred)) focusTarget(options.fallback());
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && onClose) {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const items = focusable(dialogRef.current);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === titleRef.current)) {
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

  // Every dialog ends in the same footer bar. One that passes no actions of
  // its own still gets a way out there, beside the close control in the
  // header. The navigation drawer is a panel, not a task, and has none.
  const footerActions = actions ?? (onClose && placement !== "start"
    ? <Button variant="secondary" onClick={onClose}>{closeLabel}</Button> : null);

  return createPortal(
    <div className={cx("signal-theme signal-dialog-backdrop", placement === "start" && "signal-dialog-backdrop--start")}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-size={size}
        className={cx(
          "signal-dialog",
          `signal-dialog--${size}`,
          placement === "start" && "signal-dialog--start",
          className,
        )}
      >
        <header>
          <h2 id={titleId} ref={titleRef} tabIndex={initialFocus === "title" ? -1 : undefined}>{title}</h2>
          {onClose && (
            <button ref={closeButtonRef} type="button" className="signal-icon-button" aria-label={closeLabel} onClick={onClose}>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square">
                <path d="M5 5l14 14M19 5 5 19" />
              </svg>
            </button>
          )}
        </header>
        {stepper && <div className="signal-dialog__stepper">{stepper}</div>}
        {children && <div ref={bodyRef} className="signal-dialog__body">{children}</div>}
        {(footerActions || footerNote) && (
          <footer ref={footerRef}>
            {footerNote && <p className="signal-dialog__note">{footerNote}</p>}
            {footerActions}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
