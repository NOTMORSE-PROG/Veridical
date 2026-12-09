import { useId } from "react";
import { cx } from "../cx";
import { ChartLegend } from "./ChartLegend";
import { SeriesBlock } from "./ChartMarks";
import { positiveTotal, shareWidth } from "./chartMath";
import type { ChartSeries, ChartValueFormatter } from "./types";

export interface StackedBarSegment {
  label: string;
  value: number;
  series: ChartSeries;
}

export interface StackedBarProps {
  /** At most three, one per series, drawn in the order given. */
  segments: readonly StackedBarSegment[];
  /** The row's name above the bar ("Capstone Manuscript Format"). */
  label?: string;
  /** Words for each count under the bar ("9 met"). Never a percentage. */
  formatValue?: ChartValueFormatter;
  /** The counts under the bar: a plain line, or one chip per part. */
  legend?: "inline" | "chips";
  className?: string;
}

/**
 * One bar split into up to three parts. The counts are printed in a line
 * under the bar, not inside it, so a short segment never hides its number.
 */
export function StackedBar({ segments, label, formatValue, legend = "inline", className }: StackedBarProps) {
  const labelId = useId();
  const total = positiveTotal(segments.map((segment) => segment.value));
  const drawn = segments.flatMap((segment) => {
    const width = shareWidth(segment.value, total);
    return width === null ? [] : [{ ...segment, width }];
  });
  return (
    <div
      className={cx("signal-chart-stack", className)}
      role={label !== undefined ? "group" : undefined}
      aria-labelledby={label !== undefined ? labelId : undefined}
    >
      {label !== undefined && <p id={labelId} className="signal-chart-stack__label">{label}</p>}
      <div className="signal-chart-stack__bar">
        {/* With nothing to count the bar stays as an empty track, so the row
            keeps its place and the zero counts below still read. */}
        {drawn.length === 0 ? (
          <span className="signal-chart-stack__track" aria-hidden="true" />
        ) : (
          drawn.map((segment) => (
            <SeriesBlock key={segment.label} series={segment.series} width={segment.width} />
          ))
        )}
      </div>
      {/* A zero segment is left out of the bar but kept here. */}
      <ChartLegend
        layout={legend}
        formatValue={formatValue}
        items={segments.map((segment) => ({
          label: segment.label,
          value: Math.max(0, segment.value),
          mark: { kind: "series", series: segment.series },
        }))}
      />
    </div>
  );
}
