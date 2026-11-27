// History is one destination with two pages: the activity log and the
// stored files. They are separate addresses, so the switch between them is
// a pair of links drawn as tabs, not a tab list.
import { HISTORY_SECTIONS } from "../config/signalRoutes";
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
