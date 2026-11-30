// The name beside an icon-only control in the collapsed navigation. It shows
// while the pointer is over the control or the keyboard is on it, stays while
// the pointer moves onto the words themselves, and Escape puts it away without
// moving focus (WCAG 1.4.13).
import { type FocusEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../ui/cx";

export function RailTipAnchor({ as: Tag = "div", tip, enabled, className, onBlur, children }: {
  as?: "li" | "div";
  tip: string;
  // Off where the words are already on screen beside the icon.
  enabled: boolean;
  className?: string;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const tipRef = useRef<HTMLSpanElement>(null);
  const shown = enabled && (hovered || focused) && !dismissed;

  // The list of places can scroll, and a scrolling box clips whatever is
  // placed against it, so the tip is pinned to the window instead: level with
  // its control and starting at the control's far edge. The stylesheet adds
  // the gap. Only the two measured lengths are set here, and they are taken
  // again whenever the control moves: the list scrolls (focus can scroll a
  // control into view), the window changes size, or the column is still
  // narrowing after the click that collapsed it.
  useLayoutEffect(() => {
    const anchor = tipRef.current?.parentElement;
    if (!shown || !anchor) return;
    function place() {
      const bubble = tipRef.current;
      const control = bubble?.parentElement?.firstElementChild;
      if (!bubble || !control) return;
      const box = control.getBoundingClientRect();
      bubble.style.setProperty("--signal-rail-tip-block", `${box.top + box.height / 2}px`);
      bubble.style.setProperty("--signal-rail-tip-inline", `${box.right}px`);
    }
    place();
    const resized = new ResizeObserver(place);
    resized.observe(anchor);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      resized.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setDismissed(true);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [shown]);

  return (
    <Tag
      className={cx("signal-rail-tip-anchor", className)}
      onMouseEnter={() => { setHovered(true); setDismissed(false); }}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => { setFocused(true); setDismissed(false); }}
      onBlur={(event: FocusEvent<HTMLElement>) => { setFocused(false); onBlur?.(event); }}
    >
      {children}
      {/* The control already carries these words as its name, so the bubble
          is for people reading the screen and is kept out of the way of a
          screen reader, which would otherwise say everything twice. */}
      {shown && <span ref={tipRef} className="signal-rail-tip" role="tooltip" aria-hidden="true">{tip}</span>}
    </Tag>
  );
}
