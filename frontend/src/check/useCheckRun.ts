// Check-run data layer (F3.1-F3.6/F8.1, screens 4f/4g): manuscript picker
// for the New Check modal, create-check mutation, and the progress
// screen's polling query.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { directManuscriptUpload } from "../api/directManuscriptUpload";
import { verifyUploadFailure, type UploadAttemptScope } from "../auth/useUploadScope";
import { StaleUploadContextError, UnconfirmedUploadError, validateIngestReceipt } from "../api/uploadOutcome";
import { validateManuscriptGroup } from "../api/groupAssignmentOutcome";
import { groupOwnerCurrent, ownedGroupQueryKey, readOwnedGroup, useGroupQueryOwner } from "./groupQueryOwner";
import type {
  CheckRun,
  ConfirmGroupResponse,
  CreateCheckRunIn,
  ManuscriptGroup,
  PaginatedManuscripts,
  RerunEstimateOut,
  TitlePageProposal,
} from "../api/types";

/** The New Check modal just wants "everything ingested" — requests one
 * generously large page rather than needing its own picker pagination
 * (V-021's dashboard table owns real pagination for 100+ manuscripts). */
export function useManuscripts() {
  return useQuery({
    queryKey: ["manuscripts", "picker"],
    queryFn: () => api.get<PaginatedManuscripts>("/manuscripts?page=1&page_size=200"),
    select: (data) => data.items,
  });
}

// V-059: the upload screen the product's own description promises
// ("uploads a required format... and a manuscript") but never shipped.
// V-063 (owner's call, 2026-08-19): no longer takes a `groupLabel` --
// this modal's own free-text field was removed (see
// UploadManuscriptModal.tsx's header comment for why), so every ingest
// now starts at the backend's own "Ungrouped" default; the
// group-proposal dialog is the only place a real group gets set. The
// backend endpoint still accepts a `group_label` form field generically
// (BUG-043's fix), this UI just never sends one anymore.
export function useIngestManuscript() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, scope }: { file: File; scope: UploadAttemptScope }) => {
      await scope.verify();
      const form = new FormData();
      form.append("file", file);
      let receipt;
      try {
        const out = import.meta.env.VITE_DIRECT_MANUSCRIPT_UPLOAD_ENABLED === "true"
          ? await directManuscriptUpload(file, scope)
          : await api.post<unknown>("/manuscripts/ingest", form, {
            "X-Veridical-Expected-Instructor": String(scope.actorId),
          });
        if (!scope.isCurrent()) throw new StaleUploadContextError();
        receipt = validateIngestReceipt(out);
      } catch (error) {
        return verifyUploadFailure(error, scope);
      }
      try { await scope.verify(); }
      catch (error) {
        if (error instanceof StaleUploadContextError) throw error;
        throw new UnconfirmedUploadError();
      }
      return receipt;
    },
    onSuccess: (_out, { scope }) => {
      if (!scope.isCurrent()) return;
      // Invalidates BOTH ["manuscripts", "picker"] (New Check's dropdown)
      // and ["manuscripts", "table", ...] (the dashboard table) -- TanStack
      // Query matches by key prefix, so one call covers both without
      // either query needing to know about the other.
      queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

// V-063 (AC6): re-derives the SAME proposal shown right after upload --
// lets the "Set group" entry point (dashboard) reopen it any time later,
// so dismissing the confirm dialog is never a dead end.
export function useGroupProposal(manuscriptId: number | undefined, enabled = true) {
  const owner = useGroupQueryOwner();
  return useQuery({
    queryKey: ownedGroupQueryKey("group-proposal", owner, manuscriptId),
    queryFn: () => readOwnedGroup(owner, () => api.get<TitlePageProposal>(`/manuscripts/${manuscriptId}/group-proposal`)),
    enabled: enabled && manuscriptId !== undefined && groupOwnerCurrent(owner),
  });
}

export function useManuscriptGroup(manuscriptId: number) {
  const owner = useGroupQueryOwner();
  return useQuery({
    queryKey: ownedGroupQueryKey("manuscript-group", owner, manuscriptId),
    queryFn: () => readOwnedGroup(owner, async () => validateManuscriptGroup(await api.get<ManuscriptGroup>(`/manuscripts/${manuscriptId}/group`), manuscriptId)),
    enabled: groupOwnerCurrent(owner),
  });
}

// V-063 (AC2/AC4): applies a confirmed (or instructor-edited, or fully
// hand-typed) group proposal -- the only mutation that ever changes a
// manuscript's group via this flow.
export function useConfirmGroup(manuscriptId: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      group_name: string;
      member_names: string[];
      program_id: number | null;
      title: string | null;
      expected_group_id?: number | null;
    }) => api.patch<ConfirmGroupResponse>(`/manuscripts/${manuscriptId}/group`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
      queryClient.invalidateQueries({ queryKey: ["groups"] });
      queryClient.invalidateQueries({ queryKey: ["manuscript-group"] });
      queryClient.invalidateQueries({ queryKey: ["group-proposal"] });
      queryClient.invalidateQueries({ queryKey: ["group-collision"] });
    },
  });
}

export function useCreateCheckRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCheckRunIn) =>
      api.post<CheckRun>("/check-runs", body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["check-runs"] });
      // V-041 (design review finding): ManuscriptsTable reads
      // latest_check_run_status from the /manuscripts list, not
      // /check-runs -- without this, a freshly-created run (e.g. from
      // RerunModal, which returns to the SAME screen instead of
      // navigating away like NewCheckModal does) would leave the table
      // showing stale "Checked" instead of "Checking" until an unrelated
      // refetch happened to occur.
      queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
    },
  });
}

// V-041 (D-001 quota discipline): shown BEFORE confirming a bulk
// re-run against `rubricId`. Not Gemini-billed itself (reads audit_log,
// a cheap DB aggregate) -- `staleTime` exists to avoid re-querying on
// every checkbox toggle within one modal session, not to protect quota.
export function useRerunEstimate(
  manuscriptIds: number[],
  rubricId: number | undefined,
  // V-108: the full rubric set and roles, when every selected manuscript
  // re-runs the same set; otherwise the primary rubric alone is priced.
  rubricSet?: { rubricIds: number[]; roles: Record<number, "counts" | "reported_only"> } | null,
) {
  const sortedKey = [...manuscriptIds].sort((a, b) => a - b).join(",");
  const setKey = rubricSet ? rubricSet.rubricIds.map((id) => `${id}:${rubricSet.roles[id] ?? ""}`).join(",") : "";
  return useQuery({
    queryKey: ["rerun-estimate", rubricId, sortedKey, setKey],
    queryFn: () => {
      const params = new URLSearchParams();
      if (rubricSet && rubricSet.rubricIds.length > 1) {
        for (const id of rubricSet.rubricIds) params.append("rubric_ids", String(id));
        for (const id of rubricSet.rubricIds) {
          const role = rubricSet.roles[id];
          if (role) params.append(role === "counts" ? "counts_rubric_ids" : "reported_only_rubric_ids", String(id));
        }
      } else {
        params.append("rubric_id", String(rubricId));
      }
      for (const id of manuscriptIds) params.append("manuscript_id", String(id));
      return api.get<RerunEstimateOut>(`/check-runs/rerun-estimate?${params.toString()}`);
    },
    enabled: manuscriptIds.length > 0 && rubricId !== undefined,
    staleTime: 30_000,
  });
}

// V-108 (screen 4e): the quota estimate for one manuscript and a chosen set
// of rubrics, with any role the instructor changed. An audit-log aggregate on
// the server, so it spends no AI requests.
export function useSelectionEstimate({ manuscriptId, rubricIds, roleOverrides, enabled }: {
  manuscriptId: number | undefined;
  rubricIds: readonly number[];
  roleOverrides: Readonly<Record<number, "counts" | "reported_only">>;
  enabled: boolean;
}) {
  const overrides = rubricIds.filter((id) => roleOverrides[id]).map((id) => [id, roleOverrides[id]] as const);
  return useQuery({
    queryKey: ["selection-estimate", manuscriptId, rubricIds.join(","), overrides.map(([id, role]) => `${id}:${role}`).join(",")],
    queryFn: () => {
      const params = new URLSearchParams();
      for (const id of rubricIds) params.append("rubric_ids", String(id));
      for (const [id, role] of overrides) params.append(role === "counts" ? "counts_rubric_ids" : "reported_only_rubric_ids", String(id));
      if (manuscriptId !== undefined) params.append("manuscript_id", String(manuscriptId));
      return api.get<RerunEstimateOut>(`/check-runs/rerun-estimate?${params.toString()}`);
    },
    enabled: enabled && manuscriptId !== undefined && rubricIds.length > 0,
    staleTime: 30_000,
  });
}

const TERMINAL_STATUSES = new Set(["done", "failed", "cancelled"]);

export function useCheckRun(id: number) {
  return useQuery({
    queryKey: ["check-run", id],
    queryFn: () => api.get<CheckRun>(`/check-runs/${id}`),
    // Stops polling once the run is terminal — a finished run never
    // changes again, so there's nothing left to poll for (screen 4g).
    // Stopping on a persisting fetch error too is not just an
    // optimization: without it, `query.state.data` never becomes
    // defined, so this callback keeps returning 2_000 forever and the
    // query never settles into `isError` — confirmed live (UX review,
    // V-055 4g review) as an indefinite "Loading…" state that silently
    // re-polled a dead/404'd check run 75+ times over 65+ seconds,
    // `aria-busy="true"` the whole time. The "Try again" button still
    // triggers a fresh manual fetch regardless of this setting.
    refetchInterval: (query) => {
      if (query.state.status === "error") return false;
      const status = query.state.data?.status;
      return status && TERMINAL_STATUSES.has(status) ? false : 2_000;
    },
  });
}

export function useCancelCheckRun(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<CheckRun>(`/check-runs/${id}/cancel`, {}),
    onSuccess: (run) => {
      queryClient.setQueryData(["check-run", id], run);
      queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
      queryClient.invalidateQueries({ queryKey: ["check-runs"] });
    },
  });
}
