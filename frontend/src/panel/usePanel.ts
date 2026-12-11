// Panel data layer (V-109; backend V-100, V-103). Instructor side: panelist
// accounts and invites, who sits on each group's panel, the overview across
// groups and the comparison of one check. Panelist side: home, the score
// sheet and the read-only report and manuscript of an assigned check.
//
// The invite link travels only in the mutation result handed to the caller.
// It is never put in a query, the URL or browser storage. The mutations that
// carry it (create, reissue, accept) are kept for no time once nothing
// observes them (gcTime 0), and their callers reset them when the dialog or
// page that used them is done, so the link or the new password does not stay
// in the mutation cache either.
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type {
  DocumentParagraphsOut,
  GroupPanelOut,
  InviteAcceptIn,
  InvitePreviewOut,
  Instructor,
  ManuscriptViewerOut,
  PaginatedPanelists,
  PaginatedPanelOverview,
  PanelComparisonOut,
  PanelHomeOut,
  PanelistCreateIn,
  PanelistInviteOut,
  PanelistOut,
  PanelistReportOut,
  PanelSheetOut,
  CheckRun,
  ComparisonPanelistOut,
  SheetEntryIn,
} from "../api/types";
import { PANEL_CHECK_SCAN_LIMIT, PANEL_CHECK_STALE_MS, PANEL_LIST_PAGE_SIZE } from "../config/ui";

const PANELISTS_KEY = ["panel", "panelists"] as const;
const OVERVIEW_KEY = ["panel", "overview"] as const;

export function groupPanelKey(groupId: number) {
  return ["panel", "group", groupId] as const;
}

const COMPARISON_PREFIX = ["panel", "comparison"] as const;

export function comparisonKey(checkRunId: number) {
  return [...COMPARISON_PREFIX, checkRunId] as const;
}

export function sheetKey(checkRunId: number) {
  return ["panel", "sheet", checkRunId] as const;
}

const HOME_KEY = ["panel", "home"] as const;

function validRun(id: number): boolean {
  return Number.isInteger(id) && id > 0;
}

// ---- instructor ------------------------------------------------------------

export function usePanelists() {
  return useQuery({
    queryKey: PANELISTS_KEY,
    queryFn: () => api.get<PaginatedPanelists>(`/panelists?page_size=${PANEL_LIST_PAGE_SIZE}`),
  });
}

/** `program` keeps groups of one program (or the unset value), for the
 * Overview's Program filter; undefined lists every group. */
export function usePanelOverview(program?: string) {
  const scope = program === undefined ? "" : `&program=${encodeURIComponent(program)}`;
  return useQuery({
    queryKey: program === undefined ? OVERVIEW_KEY : [...OVERVIEW_KEY, program],
    queryFn: () => api.get<PaginatedPanelOverview>(`/panel-overview?page_size=${PANEL_LIST_PAGE_SIZE}${scope}`),
  });
}

function useRefreshPanel() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: PANELISTS_KEY });
    void queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY });
    // A comparison names who is on the panel now, so a changed panel or
    // account makes every cached comparison out of date.
    void queryClient.invalidateQueries({ queryKey: COMPARISON_PREFIX });
  };
}

/** Creates the account and returns the one-time link to the caller only. */
export function useCreatePanelist() {
  const refresh = useRefreshPanel();
  return useMutation({
    mutationFn: (body: PanelistCreateIn) => api.post<PanelistInviteOut>("/panelists", body),
    onSuccess: refresh,
    gcTime: 0,
  });
}

/** Issues a new link; the earlier one stops working. Also the way to reset a
 * panelist's password, since no email is ever sent. */
export function useReissueInvite() {
  const refresh = useRefreshPanel();
  return useMutation({
    mutationFn: (panelistId: number) => api.post<PanelistInviteOut>(`/panelists/${panelistId}/invite`),
    onSuccess: refresh,
    gcTime: 0,
  });
}

export function useRevokeInvite() {
  const refresh = useRefreshPanel();
  return useMutation({
    mutationFn: (panelistId: number) => api.delete<PanelistOut>(`/panelists/${panelistId}/invite`),
    onSuccess: refresh,
  });
}

export function useSetPanelistActive() {
  const refresh = useRefreshPanel();
  return useMutation({
    mutationFn: ({ panelistId, active }: { panelistId: number; active: boolean }) =>
      api.post<PanelistOut>(`/panelists/${panelistId}/${active ? "reactivate" : "deactivate"}`),
    onSuccess: refresh,
  });
}

export function useGroupPanel(groupId: number | undefined) {
  return useQuery({
    queryKey: groupPanelKey(groupId ?? 0),
    queryFn: () => api.get<GroupPanelOut>(`/groups/${groupId}/panel`),
    enabled: groupId !== undefined && groupId > 0,
  });
}

/** Sends the whole panel; anyone left out is removed from it. */
export function useSetGroupPanel(groupId: number) {
  const queryClient = useQueryClient();
  const refresh = useRefreshPanel();
  return useMutation({
    mutationFn: (panelistIds: number[]) => api.put<GroupPanelOut>(`/groups/${groupId}/panel`, { panelist_ids: panelistIds }),
    onSuccess: (panel) => {
      queryClient.setQueryData(groupPanelKey(groupId), panel);
      refresh();
    },
  });
}

export function usePanelComparison(checkRunId: number) {
  return useQuery({
    queryKey: comparisonKey(checkRunId),
    queryFn: () => api.get<PanelComparisonOut>(`/check-runs/${checkRunId}/panel`),
    enabled: validRun(checkRunId),
  });
}

export function useReopenSheet(checkRunId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sheetId, revision }: { sheetId: number; revision: number }) =>
      api.post<ComparisonPanelistOut>(`/check-runs/${checkRunId}/panel/sheets/${sheetId}/reopen`, { expected_revision: revision }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: comparisonKey(checkRunId) });
      void queryClient.invalidateQueries({ queryKey: OVERVIEW_KEY });
      void queryClient.invalidateQueries({ queryKey: ["report", checkRunId] });
    },
  });
}

/** Score sheet counts of one finished check, as the comparison reports them. */
export interface CheckSheetCounts {
  checkRunId: number;
  finishedAt: string | null;
  // Panelists on the group's panel now.
  onPanel: number;
  submitted: number;
  // Opened or reopened, not submitted.
  drafts: number;
  // Every sheet that exists for the check, on the panel or not.
  sheets: number;
}

/**
 * Score sheets per group across the newest finished checks, newest first,
 * so a sheet submitted on an older check is never hidden behind the latest
 * one. Reads the instructor's checks, then the comparison of each.
 */
export function useGroupCheckSheets() {
  const runs = useQuery({ queryKey: ["check-runs"], queryFn: () => api.get<CheckRun[]>("/check-runs") });
  const done = (runs.data ?? [])
    .filter((run) => run.status === "done")
    .sort((a, b) => (b.finished_at ?? "").localeCompare(a.finished_at ?? "") || b.id - a.id)
    .slice(0, PANEL_CHECK_SCAN_LIMIT);
  const comparisons = useQueries({
    queries: done.map((run) => ({
      queryKey: comparisonKey(run.id),
      queryFn: () => api.get<PanelComparisonOut>(`/check-runs/${run.id}/panel`),
      staleTime: PANEL_CHECK_STALE_MS,
    })),
  });
  const byGroup = new Map<number, CheckSheetCounts[]>();
  done.forEach((run, index) => {
    const data = comparisons[index]?.data;
    if (!data || data.group_id === null) return;
    const onPanel = data.panelists.filter((panelist) => panelist.on_panel);
    const counts: CheckSheetCounts = {
      checkRunId: run.id,
      finishedAt: run.finished_at,
      onPanel: onPanel.length,
      submitted: onPanel.filter((panelist) => panelist.state === "submitted").length,
      drafts: onPanel.filter((panelist) => panelist.state === "draft" || panelist.state === "reopened").length,
      sheets: data.panelists.filter((panelist) => panelist.sheet_id !== null).length,
    };
    byGroup.set(data.group_id, [...(byGroup.get(data.group_id) ?? []), counts]);
  });
  return {
    byGroup,
    isPending: runs.isPending || comparisons.some((query) => query.isPending),
    isError: runs.isError,
  };
}

// ---- invite (public) -------------------------------------------------------

export function useInvitePreview(token: string | null, enabled = true) {
  return useQuery({
    // The token is a secret, so the cache key never holds it.
    queryKey: ["invite", "preview"],
    queryFn: () => api.getPublic<InvitePreviewOut>(`/auth/invite/${encodeURIComponent(token ?? "")}`),
    enabled: enabled && Boolean(token),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
}

/** Sets the password from the link. The caller decides when to drop other
 * cached data, so the preview of the now spent link is not read again. */
export function useAcceptInvite() {
  return useMutation({
    mutationFn: ({ token, body }: { token: string; body: InviteAcceptIn }) =>
      api.post<Instructor>(`/auth/invite/${encodeURIComponent(token)}`, body),
    gcTime: 0,
  });
}

// ---- panelist --------------------------------------------------------------

export function usePanelHome() {
  return useQuery({
    queryKey: HOME_KEY,
    queryFn: () => api.get<PanelHomeOut>(`/panel/home?page_size=${PANEL_LIST_PAGE_SIZE}`),
  });
}

export function useScoreSheet(checkRunId: number) {
  return useQuery({
    queryKey: sheetKey(checkRunId),
    queryFn: () => api.get<PanelSheetOut>(`/panel/check-runs/${checkRunId}/sheet`),
    enabled: validRun(checkRunId),
  });
}

function useSheetWrite<TVariables>(checkRunId: number, write: (variables: TVariables) => Promise<PanelSheetOut>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (sheet) => {
      queryClient.setQueryData(sheetKey(checkRunId), sheet);
      void queryClient.invalidateQueries({ queryKey: HOME_KEY });
      // Submitting releases what the instructor recorded; the report reads it again.
      void queryClient.invalidateQueries({ queryKey: ["panel", "report", checkRunId] });
    },
  });
}

export function useSetSheetEntry(checkRunId: number) {
  return useSheetWrite(checkRunId, ({ criterionId, body }: { criterionId: number; body: SheetEntryIn }) =>
    api.put<PanelSheetOut>(`/panel/check-runs/${checkRunId}/sheet/entries/${criterionId}`, body));
}

export function useAcceptAllSuggestions(checkRunId: number) {
  return useSheetWrite(checkRunId, (revision: number) =>
    api.post<PanelSheetOut>(`/panel/check-runs/${checkRunId}/sheet/accept-all`, { expected_revision: revision }));
}

export function useSubmitSheet(checkRunId: number) {
  return useSheetWrite(checkRunId, (revision: number) =>
    api.post<PanelSheetOut>(`/panel/check-runs/${checkRunId}/sheet/submit`, { expected_revision: revision }));
}

export function usePanelistReport(checkRunId: number, enabled = true) {
  return useQuery({
    queryKey: ["panel", "report", checkRunId],
    queryFn: () => api.get<PanelistReportOut>(`/panel/check-runs/${checkRunId}/report`),
    enabled: enabled && validRun(checkRunId),
  });
}

export function usePanelistViewer(checkRunId: number) {
  return useQuery({
    queryKey: ["panel", "document", checkRunId],
    queryFn: () => api.get<ManuscriptViewerOut>(`/panel/check-runs/${checkRunId}/document`),
    enabled: validRun(checkRunId),
  });
}

export function usePanelistParagraphs(checkRunId: number, enabled: boolean) {
  return useQuery({
    queryKey: ["panel", "document", checkRunId, "paragraphs"],
    queryFn: () => api.get<DocumentParagraphsOut>(`/panel/check-runs/${checkRunId}/document/paragraphs`),
    enabled: enabled && validRun(checkRunId),
  });
}
