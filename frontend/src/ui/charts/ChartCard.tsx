import { useId, type ReactNode } from "react";
import { cx } from "../../components/cx";
import { ChartTableDisclosure } from "./ChartTable";
import type { ChartTableData } from "./types";

interface ChartCardBase {
  title: string;
  /** The card title is an <h3> under a page's section headings. */
  headingLevel?: 2 | 3 | 4;
  /** A link to the full list or the filtered destination ("Open Library"). */
  footerLink?: ReactNode;
  className?: string;
}

export interface ChartCardWithData extends ChartCardBase {
  /** A sentence written from the data ("17 checked. Most are Ready."), not a caption. */
  takeaway: string;
  /** The chart itself. */
  children: ReactNode;
  /** A ChartLegend. Leave out only when the chart prints its own labelled counts. */
  legend?: ReactNode;
  /** A line under the legend that states what the chart leaves out, in words. */
  note?: ReactNode;
  /** Every number in the chart, behind "View as table". */
  table: ChartTableData;
  empty?: never;
}

export interface ChartCardEmpty extends ChartCardBase {
  /** Shown instead of the chart, legend and table when there is nothing to draw. */
  empty: ReactNode;
  takeaway?: never;
  children?: never;
  legend?: never;
  note?: never;
  table?: never;
}

export type ChartCardProps = ChartCardWithData | ChartCardEmpty;

/**
 * Wraps every chart in one reading order: title, takeaway, chart, legend,
 * "View as table", footer link. The picture is never the only place a
 * number appears.
 */
export function ChartCard(props: ChartCardProps) {
  const { title, headingLevel = 3, footerLink, className } = props;
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;
  return (
    <section className={cx("signal-chart-card", className)} aria-labelledby={headingId}>
      <Heading id={headingId} className="signal-chart-card__title">{title}</Heading>
      {props.table === undefined ? (
        <div className="signal-chart-card__empty">{props.empty}</div>
      ) : (
        <>
          <p className="signal-chart-card__takeaway">{props.takeaway}</p>
          <div className="signal-chart-card__chart">{props.children}</div>
          {props.legend}
          {props.note !== undefined && <p className="signal-chart-card__note">{props.note}</p>}
          <ChartTableDisclosure table={props.table} />
        </>
      )}
      {footerLink !== undefined && <div className="signal-chart-card__footer">{footerLink}</div>}
    </section>
  );
}
