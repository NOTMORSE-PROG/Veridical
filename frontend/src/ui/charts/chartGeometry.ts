/*
 * Numbers the chart SVGs need as attributes. CSS tokens size the charts on
 * the page (so they follow browser zoom); these are the internal drawing
 * units inside each SVG, kept here so no component carries a bare literal.
 *
 * The donut and sparkline draw in a viewBox, so their numbers are viewBox
 * units. The bar segments have no viewBox, so the hatch numbers are CSS
 * pixels at 100% zoom.
 */
export const CHART_HATCH = {
  // One diagonal line every 6px reads as a texture, not as noise, at the
  // 1.5rem bar height.
  tile: 6,
  stroke: 2,
  angle: 45,
} as const;

// The donut viewBox is 100 units across, drawn at --signal-chart-donut-size
// (10rem), so 1 unit is 0.1rem.
export const CHART_DONUT = {
  viewBox: 100,
  // --signal-chart-bar-size (1.5rem) in a 10rem donut.
  ringWidth: 15,
  // About 2px between neighbouring segments, so two band colours of close
  // luminance never touch.
  gap: 1.25,
  // The 1.5rem surface disc that carries a segment's band icon.
  iconDisc: 15,
  iconGlyph: 10,
  // A segment smaller than this share of the ring is too short to hold its
  // icon without the disc spilling onto its neighbours.
  iconMinShare: 0.08,
} as const;

// Drawn at --signal-chart-label-width by --signal-space-10 (10rem by 3rem),
// so the viewBox keeps the same 10:3 shape and the line never stretches.
export const CHART_SPARKLINE = {
  width: 100,
  height: 30,
  // 1 unit is 1.6px at 100% zoom: a 2px line and a dot 3px across its radius.
  stroke: 1.25,
  dotRadius: 1.9,
} as const;

// Band icons and the dot strip marks share one small square grid.
export const CHART_GLYPH = {
  viewBox: 24,
  stroke: 3,
} as const;

export const CHART_DOT = {
  viewBox: 10,
  // The diamond is an outline, so its line has to stay thick enough to read
  // at 0.75rem: 1.5 units there is just under 2px.
  diamondStroke: 1.5,
} as const;
