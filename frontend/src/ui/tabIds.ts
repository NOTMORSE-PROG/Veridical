// Ids that tie a tab to the element holding its content. Kept apart from the
// Tabs component so a screen can label its panel without importing markup.
export function tabId(idPrefix: string, id: string) {
  return `${idPrefix}-tab-${id}`;
}

export function tabPanelId(idPrefix: string, id: string) {
  return `${idPrefix}-panel-${id}`;
}

/** Attributes for the element that holds the selected tab's content. */
export function tabPanelProps(idPrefix: string, id: string) {
  return { role: "tabpanel" as const, id: tabPanelId(idPrefix, id), "aria-labelledby": tabId(idPrefix, id) };
}
