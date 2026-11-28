// Overview data. Every figure comes from an endpoint that already exists;
// the keys sit under ["stats"] so any change that refreshes the dashboard
// counts refreshes these too.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { OriginalityBand, OriginalityOverview } from "../api/types";
import { ORIGINALITY_LIST_PAGE_SIZE } from "../config/ui";

/** The aggregates only. The manuscripts list rides along on the smallest page. */
export function useOriginalitySummary() {
  return useQuery({
    queryKey: ["stats", "originality", "summary"],
    queryFn: () => api.get<OriginalityOverview>("/stats/originality?page_size=1"),
  });
}

export interface OriginalityListFilter {
  band?: OriginalityBand;
  // A program name, or the unset value; undefined for every program.
  program?: string;
  page: number;
}

/** The manuscripts behind one bar of a chart, shown on the Overview itself. */
export function useOriginalityList(filter: OriginalityListFilter, enabled: boolean) {
  const params = new URLSearchParams({
    page: String(filter.page),
    page_size: String(ORIGINALITY_LIST_PAGE_SIZE),
  });
  if (filter.band) params.set("band", filter.band);
  if (filter.program !== undefined) params.set("program", filter.program);
  return useQuery({
    queryKey: ["stats", "originality", "list", filter],
    queryFn: () => api.get<OriginalityOverview>(`/stats/originality?${params.toString()}`),
    enabled,
    placeholderData: keepPreviousData,
  });
}
