import { useId, useState } from "react";
import type { ChartTableData } from "./types";

/** The chart's numbers as a real table: a caption, column headers and row headers. */
export function ChartTable({ caption, columns, rows }: ChartTableData) {
  return (
    <table className="signal-chart-table">
      <caption className="signal-chart-table__caption">{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column} scope="col">{column}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={`${String(row[0])}-${rowIndex}`}>
            {row.map((cell, cellIndex) =>
              cellIndex === 0 ? (
                <th key={cellIndex} scope="row">{cell}</th>
              ) : (
                <td key={cellIndex} className={typeof cell === "number" ? "signal-chart-table__number" : undefined}>
                  {cell}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * "View as table". It sits straight after the legend so a keyboard user
 * reaches it next, and it stays closed until asked so the card stays short.
 */
export function ChartTableDisclosure({ table }: { table: ChartTableData }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return (
    <div className="signal-chart-disclosure">
      <button
        type="button"
        className="signal-chart-disclosure__toggle"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((value) => !value)}
      >
        <svg className="signal-chart-disclosure__chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M9 6l6 6-6 6" />
        </svg>
        View as table
      </button>
      {/* A narrow card at high zoom can be thinner than the table, so the
          region scrolls and takes focus to let the keyboard scroll it too. */}
      <div
        id={regionId}
        className="signal-chart-disclosure__region"
        role="region"
        aria-label={table.caption}
        tabIndex={0}
        hidden={!open}
      >
        <ChartTable {...table} />
      </div>
    </div>
  );
}
