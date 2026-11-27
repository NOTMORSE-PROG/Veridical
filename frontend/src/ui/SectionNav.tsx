// A list of the sections of one long page, beside its content. The links are
// plain in-page anchors, so they work without script; a page may pass a
// handler to move focus to the section it scrolls to.
import type { MouseEvent } from "react";

export interface SectionNavItem {
  id: string;
  label: string;
}

export function SectionNav({ items, label = "On this page", onNavigate }: {
  items: readonly SectionNavItem[];
  label?: string;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <nav aria-label={label} className="signal-section-nav">
      <ul>
        {items.map((item) => (
          <li key={item.id}><a href={`#${item.id}`} onClick={onNavigate}>{item.label}</a></li>
        ))}
      </ul>
    </nav>
  );
}
