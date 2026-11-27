import { cx } from "../../components/cx";
import { ChartLegend } from "./ChartLegend";
import { BandGlyph } from "./ChartMarks";
import { CHART_DONUT } from "./chartGeometry";
import { positiveTotal } from "./chartMath";
import { orderDonutSegments } from "./chartData";
import { CHART_BAND_LABELS, type ChartBand, type ChartValueFormatter } from "./types";

export interface DonutSegment {
  band: ChartBand;
  value: number;
  /** Defaults to the band's own name. */
  label?: string;
}

export interface DonutProps {
  /** At most four, one per band. They are always drawn in band order. */
  segments: readonly DonutSegment[];
  centerValue: number | string;
  centerLabel: string;
  /** Words for each legend count, with its unit. Never a percentage. */
  formatValue?: ChartValueFormatter;
  className?: string;
}

const BAND_RING_CLASS: Record<ChartBand, string> = {
  ready: "signal-chart-ring signal-chart-ring--ready",
  conditionally_ready: "signal-chart-ring signal-chart-ring--conditionally-ready",
  not_ready: "signal-chart-ring signal-chart-ring--not-ready",
  needs_review: "signal-chart-ring signal-chart-ring--needs-review",
};

interface RingArc {
  band: ChartBand;
  dash: string;
  offset: number;
  icon: { x: number; y: number } | null;
}

function ringArcs(segments: readonly DonutSegment[]): RingArc[] {
  const centre = CHART_DONUT.viewBox / 2;
  const radius = centre - CHART_DONUT.ringWidth / 2;
  const circumference = 2 * Math.PI * radius;
  const visible = segments.filter((segment) => Number.isFinite(segment.value) && segment.value > 0);
  const total = positiveTotal(visible.map((segment) => segment.value));
  // A single band fills the ring with no gap: there is no neighbour to keep apart.
  const gap = visible.length > 1 ? CHART_DONUT.gap : 0;
  let start = 0;
  return visible.map((segment) => {
    const share = segment.value / total;
    const length = share * circumference;
    const drawn = Math.max(length - gap, 0);
    const middle = ((start + length / 2) / circumference) * 2 * Math.PI - Math.PI / 2;
    const arc: RingArc = {
      band: segment.band,
      dash: `${drawn} ${circumference - drawn}`,
      // Dash offsets run backwards, so a negative offset moves the arc forward.
      offset: -(start + gap / 2),
      icon: share >= CHART_DONUT.iconMinShare
        ? { x: centre + radius * Math.cos(middle), y: centre + radius * Math.sin(middle) }
        : null,
    };
    start += length;
    return arc;
  });
}

/**
 * Readiness of checked manuscripts, and nothing else. The ring starts at
 * twelve o'clock and runs clockwise in band order; each large enough segment
 * carries its band icon, and the legend beside it carries the numbers.
 */
export function Donut({ segments, centerValue, centerLabel, formatValue, className }: DonutProps) {
  const ordered = orderDonutSegments(segments);
  const arcs = ringArcs(ordered);
  const size = CHART_DONUT.viewBox;
  const centre = size / 2;
  const radius = centre - CHART_DONUT.ringWidth / 2;
  const discRadius = CHART_DONUT.iconDisc / 2;
  const glyphSize = CHART_DONUT.iconGlyph;
  return (
    <div className={cx("signal-chart-donut", className)}>
      <div className="signal-chart-donut__figure">
        <svg className="signal-chart-donut__svg" viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
          {/* The muted track shows only when nothing was counted. Under drawn
              segments it would fill the gaps that keep neighbouring bands apart. */}
          {arcs.length === 0 && (
            <circle cx={centre} cy={centre} r={radius} strokeWidth={CHART_DONUT.ringWidth} className="signal-chart-ring signal-chart-ring--track" />
          )}
          <g transform={`rotate(-90 ${centre} ${centre})`}>
            {arcs.map((arc) => (
              <circle
                key={arc.band}
                cx={centre}
                cy={centre}
                r={radius}
                strokeWidth={CHART_DONUT.ringWidth}
                strokeDasharray={arc.dash}
                strokeDashoffset={arc.offset}
                className={BAND_RING_CLASS[arc.band]}
              />
            ))}
          </g>
          {arcs.map((arc) =>
            arc.icon === null ? null : (
              <g key={arc.band} className="signal-chart-donut__icon">
                <circle cx={arc.icon.x} cy={arc.icon.y} r={discRadius} className="signal-chart-donut__disc" />
                <BandGlyph band={arc.band} x={arc.icon.x - glyphSize / 2} y={arc.icon.y - glyphSize / 2} size={glyphSize} />
              </g>
            ),
          )}
        </svg>
        <p className="signal-chart-donut__centre">
          <span className="signal-chart-donut__centre-value">{centerValue}</span>
          <span className="signal-chart-donut__centre-label">{centerLabel}</span>
        </p>
      </div>
      <ChartLegend
        className="signal-chart-donut__legend"
        formatValue={formatValue}
        items={ordered.map((segment) => ({
          label: segment.label ?? CHART_BAND_LABELS[segment.band],
          value: Math.max(0, segment.value),
          mark: { kind: "band", band: segment.band },
        }))}
      />
    </div>
  );
}
