import { cx } from "../../components/cx";
import { sparklineCoordinates } from "./chartData";
import { CHART_SPARKLINE } from "./chartGeometry";

export interface SparklinePoint {
  /** The period this point stands for ("Week of 3 Nov"); used by the table. */
  label: string;
  value: number;
}

export interface SparklineProps {
  points: readonly SparklinePoint[];
  /** A sentence that states what the line shows ("Most in a week: 6."). */
  summary: string;
  className?: string;
}

/**
 * A small trend line with no axes and no fill. The summary sentence beside it
 * carries the meaning; the line only shows the shape.
 */
export function Sparkline({ points, summary, className }: SparklineProps) {
  const { width, height, stroke, dotRadius } = CHART_SPARKLINE;
  const coordinates = sparklineCoordinates(points);
  const last = coordinates.at(-1);
  return (
    <div className={cx("signal-chart-sparkline", className)}>
      {last !== undefined && (
        <svg className="signal-chart-sparkline__svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
          {coordinates.length > 1 && (
            <polyline
              points={coordinates.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ")}
              strokeWidth={stroke}
              className="signal-chart-sparkline__line"
            />
          )}
          <circle cx={last.x} cy={last.y} r={dotRadius} className="signal-chart-sparkline__dot" />
        </svg>
      )}
      <p className="signal-chart-sparkline__summary">{summary}</p>
    </div>
  );
}
