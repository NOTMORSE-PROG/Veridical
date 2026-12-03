import { CHART_SPARKLINE } from "./chartGeometry";
import type { DonutSegment } from "./Donut";
import type { DotStripProps } from "./DotStrip";
import type { SparklinePoint } from "./Sparkline";
import { CHART_BAND_ORDER } from "./types";

// Pure data helpers for the charts. They live apart from the components so
// pages and tests can use them without pulling in any rendering.

/** Keeps one entry per band, in the fixed band order, whatever order the data came in. */
export function orderDonutSegments(segments: readonly DonutSegment[]): DonutSegment[] {
  return CHART_BAND_ORDER.flatMap((band) => {
    const found = segments.find((segment) => segment.band === band);
    return found === undefined ? [] : [found];
  });
}

/** Positions in viewBox units. Exported so the drawing can be tested without layout. */
export function sparklineCoordinates(points: readonly SparklinePoint[]): { x: number; y: number }[] {
  const { width, height, dotRadius, stroke } = CHART_SPARKLINE;
  // Keep the line and the end dot inside the box instead of clipping them.
  const pad = dotRadius + stroke;
  const values = points.map((point) => (Number.isFinite(point.value) ? point.value : 0));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  return values.map((value, index) => ({
    x: points.length === 1 ? width - pad : pad + (index / (points.length - 1)) * (width - 2 * pad),
    // A flat series draws a flat line through the middle rather than along an edge.
    y: span === 0 ? height / 2 : height - pad - ((value - min) / span) * (height - 2 * pad),
  }));
}

/**
 * The strip in words, so a screen reader hears who chose what without the
 * picture: "Criterion 3. Proficient: Ana Bautista, Carlo Diaz. Developing: EF.
 * AI suggestion: Proficient." Full names when given, initials otherwise.
 */
export function describeDotStrip({ levels, marks, suggested, label }: Pick<DotStripProps, "levels" | "marks" | "suggested" | "label">): string {
  const parts: string[] = [];
  if (label !== undefined) parts.push(`${label}.`);
  const placed = levels.flatMap((level) => {
    const who = marks.filter((mark) => mark.level === level).map((mark) => mark.name ?? mark.initials);
    return who.length === 0 ? [] : [`${level}: ${who.join(", ")}.`];
  });
  parts.push(...(placed.length === 0 ? ["No panel levels yet."] : placed));
  const unplaced = marks.filter((mark) => !levels.includes(mark.level));
  if (unplaced.length > 0) {
    parts.push(`Not on this scale: ${unplaced.map((mark) => `${mark.name ?? mark.initials} (${mark.level})`).join(", ")}.`);
  }
  if (suggested !== undefined) parts.push(`AI suggestion: ${suggested}.`);
  return parts.join(" ");
}
