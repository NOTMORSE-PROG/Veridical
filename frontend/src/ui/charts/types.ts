import type { ReadinessStatus } from "../../api/types";

/**
 * The three fixed series, all solid: "a" is dark, "b" mid-tone and "c" a
 * pale tint with an outline. They differ clearly in lightness, and every bar
 * also names each part with its count, so no reader has to tell the series
 * apart by colour alone.
 */
export type ChartSeries = "a" | "b" | "c";

/** A readiness band, as the report names it. */
export type ChartBand = ReadinessStatus;

/** The order every band appears in, in the donut and in its legend. */
export const CHART_BAND_ORDER: readonly ChartBand[] = [
  "ready",
  "conditionally_ready",
  "not_ready",
  "needs_review",
];

export const CHART_BAND_LABELS: Record<ChartBand, string> = {
  ready: "Ready",
  conditionally_ready: "Conditionally Ready",
  not_ready: "Not Ready",
  needs_review: "Needs Review",
};

/** Turns a count into the words a reader sees, with its unit ("6 manuscripts"). */
export type ChartValueFormatter = (value: number) => string;

export const formatPlainCount: ChartValueFormatter = (value) => String(value);

/** The data behind the "View as table" equivalent of a chart. */
export interface ChartTableData {
  caption: string;
  /** Column headers. The first column holds the row headers. */
  columns: readonly string[];
  rows: readonly (readonly (string | number)[])[];
}

export type ChartLegendMark =
  | { kind: "series"; series: ChartSeries }
  | { kind: "band"; band: ChartBand }
  | { kind: "dot" }
  | { kind: "diamond" };

export interface ChartLegendItem {
  label: string;
  mark: ChartLegendMark;
  /** Leave out for a key-only legend; the counts then live beside each bar. */
  value?: number;
}
