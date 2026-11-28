// Student Outcome sets data layer (V-108, backend V-101): the instructor's
// sets, one set's outcomes, create, import, rename, replace outcomes, delete,
// and the tag reads and writes the criteria screen uses.
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../api/client";
import type {
  OutcomeTagsRefreshOut,
  OutcomesReplaceOut,
  PaginatedStudentOutcomeSets,
  Rubric,
  StudentOutcomeIn,
  StudentOutcomeRowError,
  StudentOutcomeSet,
  StudentOutcomeSetDeleteOut,
} from "../api/types";

const SETS_KEY = ["so-sets"] as const;

export function outcomeSetQueryKey(id: number) {
  return ["so-set", id] as const;
}

export function useOutcomeSets({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: SETS_KEY,
    queryFn: () => api.get<PaginatedStudentOutcomeSets>("/so-sets"),
    enabled,
  });
}

export function useOutcomeSet(id: number | undefined) {
  return useQuery({
    queryKey: outcomeSetQueryKey(id ?? 0),
    queryFn: () => api.get<StudentOutcomeSet>(`/so-sets/${id}`),
    enabled: id !== undefined,
  });
}

/** Every set with its outcomes, for the tag picker. Sets are few, so one read
 * each is cheaper than a second list shape on the server. */
export function useAllOutcomeSets({ enabled = true }: { enabled?: boolean } = {}) {
  const list = useOutcomeSets({ enabled });
  // A list without items is read as a failed load, never as "no sets".
  const items = Array.isArray(list.data?.items) ? list.data.items : undefined;
  const malformed = list.isSuccess && items === undefined;
  const ids = enabled ? items?.map((item) => item.id) ?? [] : [];
  const sets = useQueries({
    queries: ids.map((id) => ({
      queryKey: outcomeSetQueryKey(id),
      queryFn: () => api.get<StudentOutcomeSet>(`/so-sets/${id}`),
    })),
  });
  const data = items && sets.every((query) => query.isSuccess)
    ? sets.map((query) => query.data as StudentOutcomeSet)
    : undefined;
  return {
    data,
    isPending: list.isPending || sets.some((query) => query.isPending),
    isError: list.isError || malformed || sets.some((query) => query.isError),
    refetch: () => {
      void list.refetch();
      for (const query of sets) void query.refetch();
    },
  };
}

function useInvalidateSets() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: SETS_KEY });
    void client.invalidateQueries({ queryKey: ["so-set"] });
    // Tag counts and chips on rubric criteria change with the outcomes.
    void client.invalidateQueries({ queryKey: ["rubric"] });
  };
}

export function useCreateOutcomeSet() {
  const invalidate = useInvalidateSets();
  return useMutation({
    mutationFn: (body: { title: string; program_id: number | null; outcomes?: StudentOutcomeIn[] }) =>
      api.post<StudentOutcomeSet>("/so-sets", body),
    onSuccess: invalidate,
  });
}

export function useUpdateOutcomeSet(id: number) {
  const invalidate = useInvalidateSets();
  return useMutation({
    mutationFn: (body: { title?: string; program_id?: number | null }) =>
      api.patch<StudentOutcomeSet>(`/so-sets/${id}`, body),
    onSuccess: invalidate,
  });
}

export function useReplaceOutcomes(id: number) {
  const invalidate = useInvalidateSets();
  return useMutation({
    mutationFn: ({ outcomes, force = false }: { outcomes: StudentOutcomeIn[]; force?: boolean }) =>
      api.put<OutcomesReplaceOut>(`/so-sets/${id}/outcomes${force ? "?force=true" : ""}`, { outcomes }),
    onSuccess: invalidate,
  });
}

export function useDeleteOutcomeSet() {
  const invalidate = useInvalidateSets();
  return useMutation({
    mutationFn: ({ id, force = false }: { id: number; force?: boolean }) =>
      api.delete<StudentOutcomeSetDeleteOut>(`/so-sets/${id}${force ? "?force=true" : ""}`),
    onSuccess: invalidate,
  });
}

export function useImportOutcomeSet() {
  const invalidate = useInvalidateSets();
  return useMutation({
    mutationFn: ({ file, title, programId }: { file: File; title: string; programId: number | null }) => {
      const form = new FormData();
      form.append("file", file);
      if (title.trim()) form.append("title", title.trim());
      if (programId !== null) form.append("program_id", String(programId));
      return api.post<StudentOutcomeSet>("/so-sets/import", form);
    },
    onSuccess: invalidate,
  });
}

/** Tags only, on any version, including one a check already used. */
export function useSaveOutcomeTags(rubricId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (criteria: { criterion_id: number; so_outcome_ids: number[] }[]) =>
      api.put<Rubric>(`/rubrics/${rubricId}/outcome-tags`, { criteria }),
    onSuccess: (rubric) => {
      client.setQueryData(["rubric", rubricId], rubric);
      void client.invalidateQueries({ queryKey: SETS_KEY });
      void client.invalidateQueries({ queryKey: ["so-set"] });
    },
  });
}

/** The per-row problems of a refused outcome list or import, when the server sent them. */
export function outcomeRowErrors(error: unknown): StudentOutcomeRowError[] {
  if (!(error instanceof ApiError) || error.code !== "invalid_student_outcomes") return [];
  const rows = error.details.errors;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const value = item as Record<string, unknown>;
    if (typeof value.message !== "string") return [];
    return [{
      row: typeof value.row === "number" ? value.row : null,
      field: typeof value.field === "string" ? value.field : null,
      message: value.message,
    }];
  });
}

/** How many criterion tags a refused removal would take with it. */
export function inUseTagCount(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== "student_outcome_in_use") return null;
  const count = error.details.tag_count;
  return typeof count === "number" ? count : null;
}

/** Replaces one check's own copy of its tags with today's tags. After the
 * final decision the server asks for an explicit confirmation. */
export function useRefreshOutcomeTags(checkRunId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (confirmAfterDecision: boolean) =>
      api.post<OutcomeTagsRefreshOut>(`/check-runs/${checkRunId}/outcome-tags/refresh`, { confirm_after_decision: confirmAfterDecision }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["report", checkRunId], exact: true }); },
  });
}
