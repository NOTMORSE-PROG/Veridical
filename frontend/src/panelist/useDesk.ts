// Panelist desk data layer (V-116). The panel works on findings together and
// the chair records the group's result, all through the panelist's own routes
// (/panel/check-runs/:id/...). Every answer that carries the panelist's view
// of the report replaces the cached copy, so the desk never shows a finding
// or a frozen state older than the last write.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type {
  PanelistChairComparisonOut,
  PanelistDecisionIn,
  PanelistFindingActionOut,
  PanelistFindingHistory,
  PanelistReopenIn,
  PanelistReportOut,
} from "../api/types";
import { sheetKey } from "../panel/usePanel";

function validRun(id: number): boolean {
  return Number.isInteger(id) && id > 0;
}

export function panelistReportKey(checkRunId: number) {
  return ["panel", "report", checkRunId] as const;
}

export function chairComparisonKey(checkRunId: number) {
  return ["panel", "chair-comparison", checkRunId] as const;
}

function findingHistoryKey(checkRunId: number, flagId: number) {
  return ["panel", "finding-history", checkRunId, flagId] as const;
}

const FINDINGS = (checkRunId: number) => `/panel/check-runs/${checkRunId}/findings`;

/** Everything a write on the desk can change somewhere else on the screen. */
function useRefreshDesk(checkRunId: number) {
  const queryClient = useQueryClient();
  return (report?: PanelistReportOut) => {
    if (report) queryClient.setQueryData(panelistReportKey(checkRunId), report);
    void queryClient.invalidateQueries({ queryKey: sheetKey(checkRunId) });
    void queryClient.invalidateQueries({ queryKey: chairComparisonKey(checkRunId) });
    void queryClient.invalidateQueries({ queryKey: ["panel", "home"] });
    void queryClient.invalidateQueries({ queryKey: ["panel", "finding-history", checkRunId] });
  };
}

export type FindingWrite =
  | { kind: "confirm"; flagId: number; note: string | null; revision: number }
  | { kind: "dismiss"; flagId: number; reason: string; revision: number }
  | { kind: "restore"; flagId: number; reason: string; revision: number }
  | { kind: "annotate"; flagId: number; annotation: string };

function findingRequest(checkRunId: number, write: FindingWrite): Promise<PanelistFindingActionOut> {
  const base = `${FINDINGS(checkRunId)}/${write.flagId}`;
  switch (write.kind) {
    case "confirm":
      return api.post<PanelistFindingActionOut>(`${base}/confirm-finding`, { note: write.note, expected_revision: write.revision });
    case "dismiss":
      return api.post<PanelistFindingActionOut>(`${base}/override`, { reason: write.reason, expected_revision: write.revision });
    case "restore":
      return api.post<PanelistFindingActionOut>(`${base}/restore`, { reason: write.reason, expected_revision: write.revision });
    case "annotate":
      return api.post<PanelistFindingActionOut>(`${base}/annotate`, { annotation: write.annotation });
  }
}

export function useFindingWrite(checkRunId: number) {
  const refresh = useRefreshDesk(checkRunId);
  return useMutation({
    mutationFn: (write: FindingWrite) => findingRequest(checkRunId, write),
    onSuccess: (out) => refresh(out.report),
    // A refused write (a recorded result, a stale revision) still means the
    // desk may be out of date, so it is read again.
    onError: () => refresh(),
  });
}

export function useFindingHistory(checkRunId: number, flagId: number, enabled: boolean) {
  return useQuery({
    queryKey: findingHistoryKey(checkRunId, flagId),
    queryFn: () => api.get<PanelistFindingHistory>(`${FINDINGS(checkRunId)}/${flagId}/history`),
    enabled: enabled && validRun(checkRunId) && flagId > 0,
  });
}

/** The submitted sheets side by side. Only the chair may ask. */
export function useChairComparison(checkRunId: number, enabled: boolean) {
  return useQuery({
    queryKey: chairComparisonKey(checkRunId),
    queryFn: () => api.get<PanelistChairComparisonOut>(`/panel/check-runs/${checkRunId}/panel`),
    enabled: enabled && validRun(checkRunId),
  });
}

export function useRecordResult(checkRunId: number) {
  const refresh = useRefreshDesk(checkRunId);
  return useMutation({
    mutationFn: (body: PanelistDecisionIn) => api.post<PanelistReportOut>(`/panel/check-runs/${checkRunId}/decision`, body),
    onSuccess: (report) => refresh(report),
    onError: () => refresh(),
  });
}

export function useReopenResult(checkRunId: number) {
  const refresh = useRefreshDesk(checkRunId);
  return useMutation({
    mutationFn: (body: PanelistReopenIn) => api.post<PanelistReportOut>(`/panel/check-runs/${checkRunId}/reopen`, body),
    onSuccess: (report) => refresh(report),
    onError: () => refresh(),
  });
}
