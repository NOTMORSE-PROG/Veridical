// Flag evidence/annotation/override data layer (F8.2/F8.4, screen 4i).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../api/client";
import type { ConfirmCitationSourceOut, CorrectStatValuesIn, CorrectStatValuesOut, FindingHistoryOut, FlagOut, OverrideFlagOut, ReportOut } from "../api/types";
import { ME_QUERY_KEY } from "../auth/useAuth";
import { isAssessmentRevision, keepNewerAssessment } from "../report/assessmentRevision";

function flagMutationOwner(client: ReturnType<typeof useQueryClient>, flagId: number) {
  const authQuery = client.getQueryCache().find({ queryKey: ME_QUERY_KEY, exact: true });
  const instructorId = client.getQueryData<{ id: number } | null>(ME_QUERY_KEY)?.id;
  const runId = client.getQueryData<FlagOut>(["flag", flagId])?.check_run_id;
  return { accepts: (out: FlagOut) => authQuery !== undefined && instructorId !== undefined
    && client.getQueryCache().find({ queryKey: ME_QUERY_KEY, exact: true }) === authQuery
    && client.getQueryData<{ id: number } | null>(ME_QUERY_KEY)?.id === instructorId
    && out?.id === flagId && runId !== undefined && out.check_run_id === runId };
}

export function useFlag(flagId: number) {
  return useQuery({
    queryKey: ["flag", flagId],
    queryFn: () => api.get<FlagOut>(`/flags/${flagId}`),
    structuralSharing: (current, incoming) => keepNewerAssessment(current as FlagOut | undefined, incoming as FlagOut),
    enabled: Number.isInteger(flagId) && flagId > 0,
  });
}

export function useAnnotateFlag(flagId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    onMutate: () => flagMutationOwner(queryClient, flagId),
    mutationFn: async (annotation: string) => {
      const expectedRun = queryClient.getQueryData<FlagOut>(["flag", flagId])?.check_run_id;
      if (!Number.isSafeInteger(expectedRun) || (expectedRun ?? 0) <= 0) {
        throw new ApiError(409, "conflict", "Reload this finding before saving an annotation.");
      }
      const out = await api.post<FlagOut>(`/flags/${flagId}/annotate`, { annotation });
      if (!out || out.id !== flagId || out.check_run_id !== expectedRun || out.annotation !== annotation) {
        throw new ApiError(502, "invalid_response", "The response did not confirm this annotation. Your unsaved note is kept.");
      }
      return out;
    },
    onSuccess: (out, _input, owner) => {
      if (owner?.accepts(out)) queryClient.setQueryData<FlagOut>(["flag", flagId], current => keepNewerAssessment(current, out));
    },
  });
}

export function useOverrideFlag(flagId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    onMutate: () => flagMutationOwner(queryClient, flagId),
    mutationFn: async (body: { reason: string; expected_revision: number }) => {
      if (!isAssessmentRevision(body.expected_revision)) throw new ApiError(409, "conflict", "Review the current assessment before overriding.");
      const out = await api.post<OverrideFlagOut>(`/flags/${flagId}/override`, body);
      if (!out || typeof out !== "object" || out.id !== flagId || !out.overridden || out.override_reason !== body.reason
        || out.assessment_revision !== body.expected_revision + 1 || out.report?.check_run_id !== out.check_run_id
        || out.report.assessment_revision !== out.assessment_revision) {
        throw new ApiError(502, "invalid_response", "The response did not confirm this override. Review the current finding before trying again.");
      }
      return out;
    },
    onSuccess: (out, _input, owner) => {
      if (!owner?.accepts(out) || out.report?.check_run_id !== out.check_run_id) return;
      queryClient.setQueryData<FlagOut>(["flag", flagId], current => keepNewerAssessment(current, out));
      queryClient.setQueryData<ReportOut>(["report", out.report.check_run_id], current => keepNewerAssessment(current, out.report));
      // BUG-033: the report's flags panel is its own query
      // (["report", id, "flags"], useReport.ts's useFlags) — without
      // this, an instructor who overrides here and clicks "View updated
      // report" would see a stale ACTIVE row in that panel until a
      // manual refetch, reintroducing the exact "overridden must not
      // read the same as active" failure this ticket exists to fix, one
      // layer up (design review spec, required not optional).
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "flags"] });
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "escalated"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

// BUG-518: the instructor agrees the finding is a real issue. It keeps
// counting for readiness; only its review state changes.
export function useConfirmFinding(flagId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    onMutate: () => flagMutationOwner(queryClient, flagId),
    mutationFn: async (body: { note: string | null; expected_revision: number }) => {
      if (!isAssessmentRevision(body.expected_revision)) throw new ApiError(409, "conflict", "Review the current assessment before confirming this finding.");
      const out = await api.post<ConfirmCitationSourceOut>(`/flags/${flagId}/confirm-finding`, body);
      if (!out || typeof out !== "object" || out.id !== flagId || !out.finding_confirmed || out.overridden
        || out.assessment_revision !== body.expected_revision + 1 || out.report?.check_run_id !== out.check_run_id
        || out.report.assessment_revision !== out.assessment_revision) {
        throw new ApiError(502, "invalid_response", "The response did not confirm this finding. Review the current finding before trying again.");
      }
      return out;
    },
    onSuccess: (out, _input, owner) => {
      if (!owner?.accepts(out) || out.report?.check_run_id !== out.check_run_id) return;
      queryClient.setQueryData<FlagOut>(["flag", flagId], current => keepNewerAssessment(current, out));
      queryClient.setQueryData<ReportOut>(["report", out.report.check_run_id], current => keepNewerAssessment(current, out.report));
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "flags"] });
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "escalated"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

// BUG-078: byte-identical onSuccess shape to useOverrideFlag (same three
// setQueryData/invalidateQueries calls) — reusing it means the report's
// flags panel correctly stops showing this flag as active, for free.
export function useConfirmCitationSource(flagId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    onMutate: () => flagMutationOwner(queryClient, flagId),
    mutationFn: async (body: { reason: string; expected_revision: number }) => {
      if (!isAssessmentRevision(body.expected_revision)) throw new ApiError(409, "conflict", "Review the current assessment before confirming a source.");
      const out = await api.post<ConfirmCitationSourceOut>(`/flags/${flagId}/confirm-source`, body);
      if (!out || typeof out !== "object" || out.id !== flagId || !out.overridden || !out.confirmed_citation_source || out.override_reason !== body.reason
        || out.assessment_revision !== body.expected_revision + 1 || out.report?.check_run_id !== out.check_run_id
        || out.report.assessment_revision !== out.assessment_revision) {
        throw new ApiError(502, "invalid_response", "The response did not confirm this source judgment. Review the current finding before trying again.");
      }
      return out;
    },
    onSuccess: (out, _input, owner) => {
      if (!owner?.accepts(out) || out.report?.check_run_id !== out.check_run_id) return;
      queryClient.setQueryData<FlagOut>(["flag", flagId], current => keepNewerAssessment(current, out));
      queryClient.setQueryData<ReportOut>(["report", out.report.check_run_id], current => keepNewerAssessment(current, out.report));
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "flags"] });
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "escalated"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

// V-105/V-110: the instructor enters a statistic as the manuscript prints it
// and the check runs again on those values. The server may set the finding
// aside (or reopen one an earlier correction set aside), so the report is
// refreshed the same way as after an override.
export function useCorrectStatValues(flagId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    onMutate: () => flagMutationOwner(queryClient, flagId),
    mutationFn: async (body: CorrectStatValuesIn) => {
      if (!isAssessmentRevision(body.expected_revision)) throw new ApiError(409, "conflict", "Reload this finding before rechecking its values.");
      const out = await api.post<CorrectStatValuesOut>(`/flags/${flagId}/correct-values`, body);
      if (!out || typeof out !== "object" || out.id !== flagId || out.report?.check_run_id !== out.check_run_id) {
        throw new ApiError(502, "invalid_response", "The response did not confirm this recheck. Your corrections are kept.");
      }
      return out;
    },
    onSuccess: (out, _input, owner) => {
      if (!owner?.accepts(out) || out.report?.check_run_id !== out.check_run_id) return;
      queryClient.setQueryData<FlagOut>(["flag", flagId], current => keepNewerAssessment(current, out));
      queryClient.setQueryData<ReportOut>(["report", out.report.check_run_id], current => keepNewerAssessment(current, out.report));
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "flags"] });
      queryClient.invalidateQueries({ queryKey: ["report", out.report.check_run_id, "escalated"] });
      queryClient.invalidateQueries({ queryKey: ["stats"] });
    },
  });
}

/** Who did what to a finding, oldest first. Read only. */
export function useFindingHistory(flagId: number) {
  return useQuery({
    queryKey: ["flag", flagId, "history"],
    queryFn: () => api.get<FindingHistoryOut>(`/flags/${flagId}/history`),
    enabled: Number.isInteger(flagId) && flagId > 0,
  });
}
