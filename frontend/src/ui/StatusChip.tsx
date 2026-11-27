// The one status chip family. A chip is always an icon and a word, so its
// meaning never rests on colour. It is not used for the readiness verdict
// (ReadinessBand) and it is never a control.
import type { ReactNode } from "react";
import { cx } from "./cx";
import { SignalIcon, type SignalIconName } from "./icons";

export type StatusChipTone = "neutral" | "info" | "success" | "warning" | "danger";

const TONE_ICON: Record<StatusChipTone, SignalIconName> = {
  neutral: "neutral-circle",
  info: "info",
  success: "check-circle",
  warning: "warning",
  danger: "cross-circle",
};

export function StatusChip({
  tone = "neutral",
  icon,
  title,
  className,
  children,
}: {
  tone?: StatusChipTone;
  // Replaces the tone's default icon when another shape says it better.
  icon?: SignalIconName;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cx("signal-status-chip", `signal-status-chip--${tone}`, className)} title={title}>
      <SignalIcon name={icon ?? TONE_ICON[tone]} size={16} />
      <span className="signal-status-chip__label">{children}</span>
    </span>
  );
}

/** A quantity beside a label (a tab, a panel title, a nav item). Never a
 * judgment, so it has one neutral look. `label` replaces the bare number for
 * assistive technology with the whole phrase, written to follow the label it
 * sits beside (", 3 need you"). */
export function CountBadge({ value, label, onDark = false, decorative = false }: {
  value: number;
  label?: string;
  onDark?: boolean;
  // The surrounding control already states the count in words.
  decorative?: boolean;
}) {
  return (
    <span className={cx("signal-count-badge", onDark && "signal-count-badge--on-dark")} aria-hidden={decorative ? true : undefined}>
      <span aria-hidden={label ? true : undefined}>{value.toLocaleString()}</span>
      {label && <span className="signal-visually-hidden">{label}</span>}
    </span>
  );
}

type BandLevel = "low" | "med" | "high";

const LEVEL_WORD: Record<BandLevel, string> = { low: "Low", med: "Medium", high: "High" };
const LEVEL_BARS: Record<BandLevel, number> = { low: 1, med: 2, high: 3 };

function LevelBars({ level }: { level: BandLevel }) {
  return (
    <span className="signal-level-bars" aria-hidden="true">
      {[1, 2, 3].map((bar) => <i key={bar} data-filled={bar <= LEVEL_BARS[level] ? "true" : undefined} />)}
    </span>
  );
}

/** How serious a finding is: one, two or three bars and the word. */
export function SeverityBand({ severity, count, className }: { severity: BandLevel; count?: number; className?: string }) {
  return (
    <span className={cx("signal-severity-band", `signal-severity-band--${severity}`, className)}>
      <LevelBars level={severity} />
      <span>{LEVEL_WORD[severity]} severity</span>
      {count !== undefined && <span className="signal-severity-band__count">{count.toLocaleString()}</span>}
    </span>
  );
}

/** How much a criterion weighs. Same bars as severity, neutral ink: a heavy
 * criterion is not a risk finding. */
export function ImportanceBand({ importance, className }: { importance: BandLevel; className?: string }) {
  return (
    <span className={cx("signal-severity-band signal-severity-band--importance", className)}>
      <LevelBars level={importance} />
      <span>{LEVEL_WORD[importance]} importance</span>
    </span>
  );
}
