import { Link } from "react-router";
import { cx } from "../../components/cx";
import { SeriesBlock } from "./ChartMarks";
import { shareWidth } from "./chartMath";
import { formatPlainCount, type ChartValueFormatter } from "./types";

export interface BarChartItem {
  label: string;
  value: number;
  /** A real filtered destination for this row. The HTML label becomes the link. */
  to?: string;
}

export interface BarChartProps {
  items: readonly BarChartItem[];
  /** Words for the printed value, with its unit when the card does not name it. */
  valueLabel?: ChartValueFormatter;
  /** Names the list for screen readers ("Manuscripts by matched passages"). */
  label: string;
  className?: string;
}

/**
 * Horizontal bars on one shared scale that starts at zero. Each row is plain
 * HTML (label, then printed value) with the bar drawn beside it, so the list
 * reads correctly with the picture hidden.
 */
export function BarChart({ items, valueLabel = formatPlainCount, label, className }: BarChartProps) {
  if (items.length === 0) return null;
  const max = Math.max(0, ...items.map((item) => item.value));
  return (
    <ul className={cx("signal-chart-bars", className)} aria-label={label}>
      {items.map((item) => {
        const width = shareWidth(item.value, max);
        return (
          <li key={item.label} className="signal-chart-bars__row">
            <span className="signal-chart-bars__label">
              {item.to !== undefined ? <Link to={item.to}>{item.label}</Link> : item.label}
            </span>
            <span className="signal-chart-bars__track">
              {/* A zero prints "0" and draws no bar at all. */}
              {width !== null && <SeriesBlock series="a" width={width} />}
              <span className="signal-chart-bars__value">{valueLabel(Math.max(0, item.value))}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
