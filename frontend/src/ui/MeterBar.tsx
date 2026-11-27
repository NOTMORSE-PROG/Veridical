// A plain proportion bar. It is decorative: the numbers it draws are always
// printed in text beside it, so the bar itself is hidden from assistive
// technology. The native element does the proportion; no width is computed
// in script.
import { cx } from "./cx";

export function MeterBar({ value, max, onDark = false, slim = false, className }: {
  value: number;
  max: number;
  onDark?: boolean;
  slim?: boolean;
  className?: string;
}) {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 1;
  const safeValue = Number.isFinite(value) ? Math.min(Math.max(value, 0), safeMax) : 0;
  return (
    <progress
      aria-hidden="true"
      className={cx("signal-meter", onDark && "signal-meter--on-dark", slim && "signal-meter--slim", className)}
      value={safeValue}
      max={safeMax}
    />
  );
}
