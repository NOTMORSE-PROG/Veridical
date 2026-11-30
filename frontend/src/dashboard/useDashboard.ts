// Dashboard data layer (F8.8 first slice, screen 4e): KPI cards +
// manuscripts table.
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { DashboardStats, GroupCollisionOut, PaginatedManuscripts, ProgramOut } from "../api/types";
import { groupOwnerCurrent, ownedGroupQueryKey, readOwnedGroup, useGroupQueryOwner } from "../check/groupQueryOwner";

export type { DashboardStats };

/** `program` narrows every count (a program name, or the unset value). The
 * unnarrowed counts keep the plain ["stats"] key the shell's badges read. */
export function useDashboardStats({ enabled = true, program, retryOnMount = true }: {
  enabled?: boolean;
  program?: string;
  // False for a secondary reader of the same counts, so mounting it never
  // retries a failed request behind the block that shows the failure.
  retryOnMount?: boolean;
} = {}) {
  return useQuery({
    queryKey: program === undefined ? ["stats"] : ["stats", "program", program],
    queryFn: () => api.get<DashboardStats>(program === undefined ? "/stats" : `/stats?program=${encodeURIComponent(program)}`),
    enabled,
    retryOnMount,
  });
}

// V-062 (AC5): `program` is optional -- omitted entirely (not sent as an
// empty string) when the filter is cleared, matching the query builder
// pattern `useRerunEstimate` already uses.
export function useManuscriptsPage(page: number, pageSize = 20, program?: string, enabled = true) {
  const query = program ? `&program=${encodeURIComponent(program)}` : "";
  return useQuery({
    queryKey: ["manuscripts", "table", page, pageSize, program ?? null],
    queryFn: () =>
      api.get<PaginatedManuscripts>(`/manuscripts?page=${page}&page_size=${pageSize}${query}`),
    enabled,
  });
}

// V-062 (AC5): backs the dashboard's program filter -- the list itself
// (CS/IT today) is data, not something the frontend hardcodes.
export function usePrograms() {
  return useQuery({
    queryKey: ["programs"],
    queryFn: () => api.get<ProgramOut[]>("/programs"),
  });
}

// V-063 (owner's call, 2026-08-19): a READ-ONLY pre-check the confirm
// form calls WHILE the instructor edits the group name/members, so rule
// 3's "propose the match, do not apply it" collision is disclosed BEFORE
// they confirm, not only after via a disambiguating suffix. Caller is
// expected to debounce `shortName`/`memberNames` itself (same manual
// setTimeout pattern `RerunModal.tsx` already uses) -- this hook just
// gates on there being something real to check.
export function useGroupCollisionCheck(shortName: string, memberNames: string[], excludeGroupId?: number) {
  const owner = useGroupQueryOwner();
  const trimmed = shortName.trim();
  const realMembers = memberNames.map((m) => m.trim()).filter((m) => m.length > 0);
  return useQuery({
    queryKey: ownedGroupQueryKey("group-collision", owner, trimmed, [...realMembers].sort(), excludeGroupId),
    queryFn: () => {
      const params = new URLSearchParams({ short_name: trimmed });
      for (const name of realMembers) params.append("member_names", name);
      if (excludeGroupId !== undefined) params.set("exclude_group_id", String(excludeGroupId));
      return readOwnedGroup(owner, () => api.get<GroupCollisionOut>(`/groups/collision-check?${params.toString()}`));
    },
    enabled: trimmed.length > 0 && realMembers.length > 0 && groupOwnerCurrent(owner),
  });
}
