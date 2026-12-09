import { cx } from "../cx";
import { LegendSwatch } from "./ChartMarks";
import { formatPlainCount, type ChartLegendItem, type ChartValueFormatter } from "./types";

interface ChartLegendProps {
  items: readonly ChartLegendItem[];
  /** Words for each count, with its unit. Never a percentage. */
  formatValue?: ChartValueFormatter;
  /** "list" stacks one row per item; "inline" runs them along one line under a
   * bar; "chips" draws each count and word as a small outlined chip. */
  layout?: "list" | "inline" | "chips";
  /** Names the list for screen readers when the visible heading does not. */
  label?: string;
  className?: string;
}

/**
 * Visible HTML legend. Each row repeats the chart's own mark, then the label,
 * then the count, so the numbers can be read without the picture at all.
 */
export function ChartLegend({ items, formatValue = formatPlainCount, layout = "list", label, className }: ChartLegendProps) {
  if (items.length === 0) return null;
  return (
    <ul
      className={cx("signal-chart-legend", layout === "inline" && "signal-chart-legend--inline", layout === "chips" && "signal-chart-legend--chips", className)}
      aria-label={label}
    >
      {items.map((item) => {
        const value = item.value === undefined
          ? null
          : <span className="signal-chart-legend__value">{formatValue(item.value)}</span>;
        // Under a bar the count leads ("9 met"); in a list it sits at the end
        // of the row so the counts line up in one column.
        return (
          <li key={item.label} className="signal-chart-legend__item">
            <LegendSwatch mark={item.mark} />
            {layout !== "list" && value}
            <span className="signal-chart-legend__label">{item.label}</span>
            {layout === "list" && value}
          </li>
        );
      })}
    </ul>
  );
}
