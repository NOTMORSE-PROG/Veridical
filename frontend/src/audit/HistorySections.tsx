// History is one destination with two pages: the activity log and the
// stored files. They are separate addresses, so the switch between them is
// a pair of links drawn as tabs, not a tab list.
import type { Ref } from "react";
import { HISTORY_SECTIONS } from "../config/signalRoutes";
import { PageHeader } from "../ui/PageHeader";
import { TabLinks } from "../ui/Tabs";

export const HISTORY_PURPOSE = "What VERIDICAL and you did, and the files it keeps.";

export function HistorySections({ current }: { current: (typeof HISTORY_SECTIONS)[number]["id"] }) {
  return (
    <TabLinks
      label="History sections"
      items={HISTORY_SECTIONS.map((section) => ({
        id: section.id,
        label: section.label,
        to: section.to,
        current: section.id === current,
      }))}
    />
  );
}

/** The header both History pages share, so the title and the section links
 * sit in the same place on each. */
export function HistoryHeader({ current, headingRef, headingId }: {
  current: (typeof HISTORY_SECTIONS)[number]["id"];
  headingRef?: Ref<HTMLHeadingElement>;
  headingId?: string;
}) {
  return (
    <div className="signal-section-flow signal-history-header">
      <PageHeader title="History" headingRef={headingRef} headingId={headingId} purpose={<p>{HISTORY_PURPOSE}</p>} />
      <HistorySections current={current} />
    </div>
  );
}
