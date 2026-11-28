// A show-and-hide section: a real button with aria-expanded, and the content
// after it in reading order. Used where a native <details> would put the
// summary text and the control's name out of step.
import { type ReactNode, useId, useState } from "react";
import { cx } from "./cx";
import { SignalIcon } from "./icons";

export function Disclosure({ summary, children, defaultOpen = false, variant = "plain", className, summaryLabel }: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  variant?: "plain" | "boxed";
  className?: string;
  // A longer accessible name when several disclosures share one summary text.
  summaryLabel?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const regionId = useId();
  return (
    <div className={cx("signal-disclosure", variant === "boxed" && "signal-disclosure--boxed", className)}>
      <button
        type="button"
        className="signal-disclosure__toggle"
        aria-expanded={open}
        aria-controls={regionId}
        aria-label={summaryLabel}
        onClick={() => setOpen((value) => !value)}
      >
        <SignalIcon name={open ? "chevron-down" : "chevron-right"} size={16} />
        <span>{summary}</span>
      </button>
      <div id={regionId} className="signal-disclosure__region" hidden={!open}>{children}</div>
    </div>
  );
}
