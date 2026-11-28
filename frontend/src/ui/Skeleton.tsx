// A region that is still loading keeps its final size and shows grey lines,
// never a zero or an empty message. The lines are decoration; a hidden
// status says what is loading.
import { cx } from "./cx";

export function Skeleton({ label, lines = 3, className }: {
  // "Loading queue counts"
  label: string;
  lines?: number;
  className?: string;
}) {
  return (
    <div className={cx("signal-skeleton", className)} aria-busy="true">
      <span role="status" className="signal-visually-hidden">{label}</span>
      {Array.from({ length: lines }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          className={cx("signal-skeleton__line", index % 2 === 1 && "signal-skeleton__line--short")}
        />
      ))}
    </div>
  );
}
