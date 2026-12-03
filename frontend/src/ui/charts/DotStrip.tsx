import { cx } from "../cx";
import { ChartLegend } from "./ChartLegend";
import { DiamondMark, DotMark } from "./ChartMarks";
import { describeDotStrip } from "./chartData";

export interface DotStripMark {
  /** A panelist's initials, printed under their dot. */
  initials: string;
  /** The panelist's full name, for the spoken summary. Initials are used when it is missing. */
  name?: string;
  /** One of `levels`. */
  level: string;
}

export interface DotStripProps {
  /** The rubric levels, lowest first, one tick each. */
  levels: readonly string[];
  marks: readonly DotStripMark[];
  /** The level the AI suggested, drawn as an open diamond. */
  suggested?: string;
  /** Leads the spoken summary ("Criterion 3"). */
  label?: string;
  /** The dot and diamond key. Turn off when a table column shows it once for every row. */
  showLegend?: boolean;
  className?: string;
}

/**
 * Where each panelist placed a criterion on the rubric's scale, beside the
 * AI suggestion. One column per level, so marks never overlap however many
 * people chose the same level.
 */
export function DotStrip({ levels, marks, suggested, label, showLegend = true, className }: DotStripProps) {
  if (levels.length === 0) return null;
  return (
    <div className={cx("signal-chart-dotstrip", className)}>
      <p className="signal-chart-sr-only">{describeDotStrip({ levels, marks, suggested, label })}</p>
      <ol className="signal-chart-dotstrip__scale" aria-hidden="true">
        {levels.map((level) => {
          const here = marks.filter((mark) => mark.level === level);
          return (
            <li key={level} className="signal-chart-dotstrip__level">
              <svg className="signal-chart-dotstrip__tick" aria-hidden="true" focusable="false">
                <line x1="0" y1="50%" x2="100%" y2="50%" className="signal-chart-dotstrip__axis" />
                <line x1="50%" y1="0" x2="50%" y2="100%" className="signal-chart-dotstrip__axis" />
              </svg>
              <span className="signal-chart-dotstrip__marks">
                {suggested === level && (
                  <span className="signal-chart-dotstrip__mark">
                    <DiamondMark />
                    <span className="signal-chart-dotstrip__initials">AI</span>
                  </span>
                )}
                {here.map((mark, index) => (
                  <span key={`${mark.initials}-${index}`} className="signal-chart-dotstrip__mark">
                    <DotMark />
                    <span className="signal-chart-dotstrip__initials">{mark.initials}</span>
                  </span>
                ))}
              </span>
              <span className="signal-chart-dotstrip__level-name">{level}</span>
            </li>
          );
        })}
      </ol>
      {showLegend && (
        <ChartLegend
          layout="inline"
          className="signal-chart-dotstrip__legend"
          items={[
            { label: "Panelist", mark: { kind: "dot" } },
            ...(suggested !== undefined ? [{ label: "AI suggestion", mark: { kind: "diamond" } } as const] : []),
          ]}
        />
      )}
    </div>
  );
}
