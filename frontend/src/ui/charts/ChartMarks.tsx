import { CHART_DOT, CHART_GLYPH } from "./chartGeometry";
import type { ChartBand, ChartLegendMark, ChartSeries } from "./types";

const SERIES_FILL_CLASS: Record<ChartSeries, string> = {
  a: "signal-chart-fill signal-chart-fill--a",
  b: "signal-chart-fill signal-chart-fill--b",
  c: "signal-chart-fill signal-chart-fill--c",
};

/**
 * Fills the whole of its parent <svg> with one series. Every series is a
 * solid fill: "a" dark, "b" mid-tone and "c" a pale tint with its own
 * outline, so the three differ in lightness and "c" keeps a visible edge
 * against the card and the empty track. The words and counts beside every
 * bar carry the meaning; the fill only repeats it.
 */
export function SeriesFill({ series }: { series: ChartSeries }) {
  return <rect width="100%" height="100%" className={SERIES_FILL_CLASS[series]} />;
}

const SERIES_SEGMENT_CLASS: Record<ChartSeries, string> = {
  a: "signal-chart-segment signal-chart-segment--a",
  b: "signal-chart-segment signal-chart-segment--b",
  c: "signal-chart-segment signal-chart-segment--c",
};

/**
 * One coloured block of a bar. The width is an SVG attribute (a share of the
 * row) rather than a style, so the block needs no inline CSS.
 */
export function SeriesBlock({ series, width }: { series: ChartSeries; width: string }) {
  return (
    <svg className={SERIES_SEGMENT_CLASS[series]} width={width} aria-hidden="true" focusable="false">
      <SeriesFill series={series} />
    </svg>
  );
}

const BAND_GLYPH_CLASS: Record<ChartBand, string> = {
  ready: "signal-chart-glyph signal-chart-glyph--ready",
  conditionally_ready: "signal-chart-glyph signal-chart-glyph--conditionally-ready",
  not_ready: "signal-chart-glyph signal-chart-glyph--not-ready",
  needs_review: "signal-chart-glyph signal-chart-glyph--needs-review",
};

// A shape per band, so the band survives without its colour: a check, a
// half-filled circle, a cross and a question mark.
function BandGlyphShapes({ band }: { band: ChartBand }) {
  switch (band) {
    case "ready":
      return <path d="M5 12.5l4.5 4.5L19 7" className="signal-chart-glyph__line" />;
    case "conditionally_ready":
      return (
        <>
          <circle cx="12" cy="12" r="7.5" className="signal-chart-glyph__line" />
          <path d="M12 4.5a7.5 7.5 0 0 0 0 15z" className="signal-chart-glyph__solid" />
        </>
      );
    case "not_ready":
      return <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" className="signal-chart-glyph__line" />;
    case "needs_review":
      return (
        <>
          <path d="M9 9.2a3 3 0 1 1 4.2 2.7c-.8.4-1.2 1-1.2 1.8v.8" className="signal-chart-glyph__line" />
          <circle cx="12" cy="18.3" r="1.6" className="signal-chart-glyph__solid" />
        </>
      );
  }
}

interface BandGlyphProps {
  band: ChartBand;
  /** Placement inside a parent SVG (the donut). Leave out for a standalone icon. */
  x?: number;
  y?: number;
  size?: number;
}

/** The band's icon. Standalone it is sized by CSS; inside the donut by its props. */
export function BandGlyph({ band, x, y, size }: BandGlyphProps) {
  const nested = size !== undefined;
  return (
    <svg
      // Only a standalone icon is sized by CSS; inside the donut a CSS size
      // would override the placement attributes below.
      className={nested ? BAND_GLYPH_CLASS[band] : `${BAND_GLYPH_CLASS[band]} signal-chart-glyph--standalone`}
      viewBox={`0 0 ${CHART_GLYPH.viewBox} ${CHART_GLYPH.viewBox}`}
      strokeWidth={CHART_GLYPH.stroke}
      x={nested ? x : undefined}
      y={nested ? y : undefined}
      width={nested ? size : undefined}
      height={nested ? size : undefined}
      aria-hidden="true"
      focusable="false"
    >
      <BandGlyphShapes band={band} />
    </svg>
  );
}

/** A panelist's level: a filled dot. */
export function DotMark() {
  const half = CHART_DOT.viewBox / 2;
  return (
    <svg className="signal-chart-dot" viewBox={`0 0 ${CHART_DOT.viewBox} ${CHART_DOT.viewBox}`} aria-hidden="true" focusable="false">
      <circle cx={half} cy={half} r={half} className="signal-chart-dot__fill" />
    </svg>
  );
}

/** The AI suggestion: an open diamond, so it never reads as a person's mark. */
export function DiamondMark() {
  const size = CHART_DOT.viewBox;
  const inset = CHART_DOT.diamondStroke / 2;
  const half = size / 2;
  return (
    <svg className="signal-chart-diamond" viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
      <polygon
        points={`${half},${inset} ${size - inset},${half} ${half},${size - inset} ${inset},${half}`}
        strokeWidth={CHART_DOT.diamondStroke}
        className="signal-chart-diamond__outline"
      />
    </svg>
  );
}

/** The swatch a legend row shows: it repeats the exact mark used in the chart. */
export function LegendSwatch({ mark }: { mark: ChartLegendMark }) {
  switch (mark.kind) {
    case "series":
      return (
        <svg className={`signal-chart-swatch signal-chart-swatch--${mark.series}`} aria-hidden="true" focusable="false">
          <SeriesFill series={mark.series} />
        </svg>
      );
    case "band":
      return <BandGlyph band={mark.band} />;
    case "dot":
      return <DotMark />;
    case "diamond":
      return <DiamondMark />;
  }
}
