// One number with its label, boxed like a Panel. As a link the whole tile is
// the link, and its accessible name carries the label, number and unit
// ("Needs you, 3 manuscripts") so the figure is never read on its own.
import { Link } from "react-router";
import { cx } from "./cx";

export function StatTile({ label, value, unit, href, emphasis = false, className }: {
  label: string;
  value: number;
  // Already in the right number ("manuscript" or "manuscripts").
  unit: string;
  href?: string;
  // Dark tile for the one figure that asks for the person.
  emphasis?: boolean;
  className?: string;
}) {
  const name = `${label}, ${value.toLocaleString()} ${unit}`;
  const classes = cx("signal-stat-tile", emphasis && "signal-stat-tile--emphasis", className);
  const content = <>
    <span className="signal-stat-tile__label" aria-hidden="true">{label}</span>
    <span className="signal-stat-tile__value" aria-hidden="true">{value.toLocaleString()}</span>
    <span className="signal-visually-hidden">{name}</span>
  </>;
  if (href !== undefined) return <Link to={href} className={classes}>{content}</Link>;
  return <div className={classes}>{content}</div>;
}
