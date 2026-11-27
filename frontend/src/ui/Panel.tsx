// The one card. Every boxed region is a Panel: a hairline box with an
// optional header, body and footer. It is never clickable as a whole; a
// selectable row is a link or button inside it.
import { createElement, type ReactNode, type Ref } from "react";
import { cx } from "./cx";

interface PanelProps {
  title?: ReactNode;
  headingLevel?: 2 | 3 | 4;
  headingId?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  // Makes the heading a programmatic focus target (route or section focus).
  headingFocusable?: boolean;
  count?: ReactNode;
  // Quiet or secondary controls only; a panel header never holds a filled button.
  actions?: ReactNode;
  footer?: ReactNode;
  // Body without padding, for tables and lists that run edge to edge.
  flush?: boolean;
  // Spacing between the body's children. "none" leaves it to the content.
  flow?: "group" | "copy" | "none";
  // The current item of a master list.
  selected?: boolean;
  variant?: "plain" | "muted" | "inset";
  as?: "section" | "div" | "aside" | "article";
  id?: string;
  label?: string;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
}

export function Panel({
  title,
  headingLevel = 2,
  headingId,
  headingRef,
  headingFocusable = false,
  count,
  actions,
  footer,
  flush = false,
  flow = "group",
  selected = false,
  variant = "plain",
  as = "section",
  id,
  label,
  className,
  bodyClassName,
  children,
}: PanelProps) {
  const heading = title === undefined ? null : createElement(
    `h${headingLevel}`,
    { id: headingId, ref: headingRef, tabIndex: headingFocusable ? -1 : undefined, className: "signal-panel__title" },
    title,
  );
  return createElement(
    as,
    {
      id,
      className: cx("signal-panel", variant !== "plain" && `signal-panel--${variant}`, selected && "signal-panel--selected", className),
      "aria-labelledby": title !== undefined && headingId ? headingId : undefined,
      "aria-label": label,
      "aria-current": selected ? "true" : undefined,
    },
    (heading || count || actions) && (
      <div className={cx("signal-panel__header", flush && "signal-panel__header--ruled")}>
        <div className="signal-panel__heading">{heading}{count}</div>
        {actions && <div className="signal-panel__actions signal-control-cluster">{actions}</div>}
      </div>
    ),
    <div className={cx(
      "signal-panel__body",
      flush ? "signal-panel__body--flush" : flow === "group" ? "signal-group-flow" : flow === "copy" ? "signal-copy-flow" : undefined,
      bodyClassName,
    )}>{children}</div>,
    footer && <div className="signal-panel__footer">{footer}</div>,
  );
}
