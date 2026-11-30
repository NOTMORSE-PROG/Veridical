// Overview data. The keys sit under ["stats"] so any change that refreshes
// the dashboard counts refreshes these too. `scope` is the page's Program
// filter (a program name, or the unset value); undefined means every program.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { OriginalityBand, OriginalityOverview, RubricPassOverview } from "../api/types";
import { ORIGINALITY_LIST_PAGE_SIZE } from "../config/ui";

function withScope(params: URLSearchParams, scope: string | undefined): URLSearchParams {
  // `scope_program` narrows the counts as well as the list, so the
  // originality block describes the same manuscripts as the rest of the page.
  if (scope !== undefined) {
    params.set("program", scope);
    params.set("scope_program", scope);
  }
  return params;
}

/** The aggregates only. The manuscripts list rides along on the smallest page. */
export function useOriginalitySummary(scope?: string) {
  const params = withScope(new URLSearchParams({ page_size: "1" }), scope);
  return useQuery({
    queryKey: ["stats", "originality", "summary", scope ?? null],
    queryFn: () => api.get<OriginalityOverview>(`/stats/originality?${params.toString()}`),
  });
}

export interface OriginalityListFilter {
  band?: OriginalityBand;
  page: number;
}

/** The manuscripts behind one bar of a chart, shown on the Overview itself. */
export function useOriginalityList(filter: OriginalityListFilter, scope: string | undefined, enabled: boolean) {
  const params = withScope(new URLSearchParams({
    page: String(filter.page),
    page_size: String(ORIGINALITY_LIST_PAGE_SIZE),
  }), scope);
  if (filter.band) params.set("band", filter.band);
  return useQuery({
    queryKey: ["stats", "originality", "list", filter, scope ?? null],
    queryFn: () => api.get<OriginalityOverview>(`/stats/originality?${params.toString()}`),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/** Per active rubric: manuscripts that met its pass mark, fell below it, or
 * have no stated result yet. */
export function useRubricPass(scope?: string) {
  const query = scope === undefined ? "" : `?program=${encodeURIComponent(scope)}`;
  return useQuery({
    queryKey: ["stats", "rubrics", scope ?? null],
    queryFn: () => api.get<RubricPassOverview>(`/stats/rubrics${query}`),
  });
}
