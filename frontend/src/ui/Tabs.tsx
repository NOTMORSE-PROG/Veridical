// The one tab bar. Tabs switch views of one thing; they are not places
// (those live in the side navigation) and not progress (the stepper).
// Keyboard follows the WAI-ARIA tabs pattern: arrows move, Home and End
// jump, and with manual activation Enter or Space selects.
import { type KeyboardEvent, type ReactNode, useRef } from "react";
import type { To } from "react-router";
import { Link } from "react-router";
import { CountBadge } from "./StatusChip";
import { cx } from "./cx";
import { tabId, tabPanelId } from "./tabIds";

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  // What the count counts, for the tab's accessible name ("2 left").
  countLabel?: string;
  // Sets the tab apart at the end of the bar.
  end?: boolean;
}

function TabLabel({ label, count, countLabel }: { label: string; count?: number; countLabel?: string }): ReactNode {
  return <>
    <span>{label}</span>
    {count !== undefined && <CountBadge value={count} label={`, ${count.toLocaleString()}${countLabel ? ` ${countLabel}` : ""}`} />}
  </>;
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  idPrefix,
  activation = "manual",
  className,
}: {
  tabs: readonly TabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  label: string;
  idPrefix: string;
  activation?: "manual" | "automatic";
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1;
    const target = event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
        : event.key === "Home" ? 0
          : event.key === "End" ? last
            : undefined;
    if (target === undefined) return;
    event.preventDefault();
    const next = tabs[target];
    listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(idPrefix, next.id))}`)?.focus();
    if (activation === "automatic") onChange(next.id);
  }

  return (
    <div ref={listRef} role="tablist" aria-label={label} className={cx("signal-tabs", className)}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={tabId(idPrefix, tab.id)}
          aria-selected={tab.id === value}
          aria-controls={tabPanelId(idPrefix, tab.id)}
          tabIndex={tab.id === value ? 0 : -1}
          className={cx("signal-tabs__tab", tab.end && "signal-tabs__tab--end")}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => move(event, index)}
        >
          <TabLabel label={tab.label} count={tab.count} countLabel={tab.countLabel} />
        </button>
      ))}
    </div>
  );
}

export interface TabLinkItem {
  id: string;
  label: string;
  to: To;
  current: boolean;
  count?: number;
  countLabel?: string;
}

/** The tab look for links between sibling pages: no tab roles, the current
 * page carries `aria-current`. */
export function TabLinks({ items, label, className }: { items: readonly TabLinkItem[]; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cx("signal-tabs signal-tabs--links", className)}>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <Link to={item.to} className="signal-tabs__tab" aria-current={item.current ? "page" : undefined}>
              <TabLabel label={item.label} count={item.count} countLabel={item.countLabel} />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
