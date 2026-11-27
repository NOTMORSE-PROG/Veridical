// V-057 — anchored coach-mark tour. Reuses Modal.tsx's own WAI-ARIA APG
// Dialog mechanics (focus trap, Escape, inert background, focus-return)
// rather than inventing a second implementation of the same pattern;
// what's new here is anchored positioning + a spotlight cutout, neither
// of which Modal.tsx needed. Custom-built, no third-party tour library
// (charter: zero-budget, custom-everything).
import { type CSSProperties, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useInertBackground } from "../ui/useInertBackground";
import { taskModalActive } from "../ui/modalActivity";
import { Button } from "../ui/Button";
import { useCoachMarkPosition } from "./useCoachMarkPosition";
import { useTour } from "./TourContext";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

function CloseIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

// One dot per step, filled/wide for the current step, filled-narrow for
// past steps, hollow for future ones -- the exact filled/hollow-by-
// state convention Stepper.tsx's own connecting rail already uses
// (DESIGN.md §2), reused here for the same "settled vs. not" meaning
// rather than inventing a second visual language for one idea.
function StepDots({ current, total }: { current: number; total: number }) {
  return (
    <div className="signal-coachmark__dots" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => {
        const stepNum = i + 1;
        const isCurrent = stepNum === current;
        const isPast = stepNum < current;
        return (
          <i key={stepNum} data-state={isCurrent ? "current" : isPast ? "past" : "next"} />
        );
      })}
    </div>
  );
}

function CoachMarkCard({
  anchorEl,
  title,
  body,
  whereHint,
  stepNumber,
  totalSteps,
  isFirst,
  isLast,
  onBack,
  onNext,
  onDismiss,
  entryActionLabel,
  onEnterTask,
}: {
  /** null = the step's control is not on this screen (BUG-091): render a
   * centered card with the step's whereHint and no spotlight. */
  anchorEl: HTMLElement | null;
  title: string;
  body: string;
  whereHint: string;
  stepNumber: number;
  totalSteps: number;
  isFirst: boolean;
  isLast: boolean;
  onBack: () => void;
  onNext: () => void;
  onDismiss: () => void;
  entryActionLabel?: string;
  onEnterTask: () => void;
}) {
  useInertBackground();
  const anchoredPosition = useCoachMarkPosition(anchorEl);
  const ready = anchorEl ? anchoredPosition !== null : true;
  const titleId = useId();
  const bodyId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const hasFocusedRef = useRef(false);

  // Full remount per step (key={step.id} at the call site) means a fresh
  // instance mounts per step, but `position` starts null on that first
  // render (the positioner needs a layout pass) -- the dialog itself
  // doesn't exist in the DOM yet on that first commit, so focusing it
  // then would silently no-op. Wait for `position` to actually resolve,
  // then focus exactly once per instance (AC6).
  useEffect(() => {
    if (!ready || hasFocusedRef.current) return;
    hasFocusedRef.current = true;
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    const [first] = card ? getFocusable(card) : [];
    (first ?? card)?.focus();
  }, [ready]);

  // Return focus on unmount -- a separate effect (not this one's cleanup)
  // since the mount-focus effect above can legitimately re-run its body
  // zero times if `position` never resolves before the step advances.
  useEffect(() => {
    return () => {
      if (taskModalActive()) return;
      // On close, prefer the anchor itself (still visible, now
      // reachable again once inert lifts) over whatever the previous
      // step's own opener was -- matches Dashboard.tsx's own rule for
      // this exact class of unmount ("focus must move to the next
      // logical heading rather than fall back to <body>").
      if (anchorEl?.isConnected) anchorEl.focus();
      else previouslyFocused.current?.focus();
    };
  }, [anchorEl]);

  // BUG-581: focus belongs in the tour while it is open. Something else can
  // still move it out (the page focusing its own heading after sign-in, for
  // one), and as the page is inert focus then ends on the page body. Bring it
  // back whenever it lands outside the card.
  useEffect(() => {
    if (!ready) return;
    const card = cardRef.current;
    if (!card) return;
    const bringBack = () => {
      if (card.isConnected && !card.contains(document.activeElement)) (getFocusable(card)[0] ?? card).focus();
    };
    function onFocusIn(event: FocusEvent) {
      if (event.target instanceof Node && !card!.contains(event.target)) bringBack();
    }
    function onFocusOut(event: FocusEvent) {
      if (event.relatedTarget === null) requestAnimationFrame(bringBack);
    }
    document.addEventListener("focusin", onFocusIn, true);
    card.addEventListener("focusout", onFocusOut);
    const frame = requestAnimationFrame(bringBack);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", onFocusIn, true);
      card.removeEventListener("focusout", onFocusOut);
    };
  }, [ready]);

  // BUG-581: the scrim lets the pointer through to the page, which is inert
  // while the tour is open, so a press there used to move focus to the page
  // body. Focus stays in the tour instead.
  useEffect(() => {
    if (!ready) return;
    function onMouseDown(event: MouseEvent) {
      const card = cardRef.current;
      if (!card || (event.target instanceof Node && card.contains(event.target))) return;
      event.preventDefault();
      if (!card.contains(document.activeElement)) (getFocusable(card)[0] ?? card).focus();
    }
    document.addEventListener("mousedown", onMouseDown, true);
    return () => document.removeEventListener("mousedown", onMouseDown, true);
  }, [ready]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onDismiss();
        return;
      }
      if (event.key !== "Tab") return;
      const card = cardRef.current;
      if (!card) return;
      const focusable = getFocusable(card);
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
  }, [onDismiss]);

  if (!ready) return null;
  const cardStyle: CSSProperties = anchoredPosition
    ? {
        position: "fixed",
        top: anchoredPosition.cardTop,
        left: anchoredPosition.cardLeft,
        maxHeight: `calc(100dvh - ${anchoredPosition.cardTop}px - var(--signal-space-4))`,
      }
    : {
        // Unanchored (BUG-091): centered in the viewport, no pointer.
        // inset+auto margins, not a transform: the entry animation's
        // `both` fill owns `transform` and would undo a translate.
        position: "fixed",
        inset: 0,
        margin: "auto",
        height: "fit-content",
        maxHeight: "calc(100dvh - 2 * var(--signal-space-4))",
      };

  return (
    <>
      {/* Spotlight cutout — a proxy overlay sized to the anchor's live
          rect, pointer-events: none so it never intercepts clicks (the
          real control underneath is intentionally inert while the tour
          is open, not reachable through the overlay — see CoachMark's
          own module doc for why). Ring reuses --color-action, the same
          near-black token already used for :focus-visible rings
          (tokens.css), not a status hue -- a spotlight is "look here,"
          not "this is flagged" (DESIGN.md §1.7's overreliance rule).
          Unanchored steps get the same scrim with no cutout. */}
      {anchoredPosition ? (
        <div
          aria-hidden="true"
          className="signal-coachmark__spotlight"
          style={{
            top: anchoredPosition.anchorRect.top - 4,
            left: anchoredPosition.anchorRect.left - 4,
            width: anchoredPosition.anchorRect.width + 8,
            height: anchoredPosition.anchorRect.height + 8,
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          data-testid="coachmark-scrim"
          className="signal-coachmark__scrim"
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="signal-theme signal-coachmark signal-copy-flow"
        style={cardStyle}
      >
        <div className="signal-inline-row signal-inline-row--start">
          <h2 id={titleId} className="signal-text-strong signal-grow">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close introduction"
            onClick={onDismiss}
            className="signal-icon-button signal-no-shrink"
          >
            <CloseIcon />
          </button>
        </div>
        <div id={bodyId} className="signal-attached-flow">
          <p className="signal-text-help">{body}</p>
          {!anchorEl && <p className="signal-text-strong">{whereHint}</p>}
        </div>
        {entryActionLabel && anchorEl && (
          <Button variant="primary" onClick={onEnterTask} disabled={anchorEl.matches(":disabled")}>
            {entryActionLabel}
          </Button>
        )}
        <div className="signal-inline-row signal-inline-row--between">
          <StepDots current={stepNumber} total={totalSteps} />
          <div className="signal-inline-row">
            {!isFirst && (
              <button
                type="button"
                onClick={onBack}
                className="signal-button signal-button--secondary"
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={onNext}
              className="signal-button signal-button--secondary"
            >
              {isLast ? "Done" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export function CoachMark() {
  const tour = useTour();
  if (!tour.resolved) return null;

  return createPortal(
    <>
      {/* UX review finding, fixed: this used to live INSIDE
          CoachMarkCard, which fully unmounts and remounts every step
          (key={step.id} below) -- a live region whose content arrives
          in the same paint as the region itself is announced
          unreliably across AT/browser combinations (WAI-ARIA authoring
          guidance: the region must already exist before its content
          changes). Rendered here instead, on the CoachMark() level,
          which re-renders but never remounts across step changes, so
          only the TEXT changes -- the reliable pattern. */}
      <span className="signal-visually-hidden" aria-live="polite">
        Step {tour.stepNumber} of {tour.totalSteps}: {tour.resolved.step.title}
      </span>
      <CoachMarkCard
        key={tour.resolved.step.id}
        anchorEl={tour.resolved.el}
        title={tour.resolved.step.title}
        body={tour.resolved.step.body}
        whereHint={tour.resolved.step.whereHint}
        stepNumber={tour.stepNumber}
        totalSteps={tour.totalSteps}
        isFirst={tour.isFirst}
        isLast={tour.isLast}
        onBack={tour.back}
        onNext={tour.isLast ? tour.dismiss : tour.next}
        onDismiss={tour.dismiss}
        entryActionLabel={tour.resolved.step.entryActionLabel}
        onEnterTask={tour.enterTask}
      />
    </>,
    document.body,
  );
}
