// Comments pinned to the manuscript (V-109, backend V-104). The instructor
// and a panelist use two doors onto the same records; which comments each
// sees is the server's rule (a panelist only ever receives their own), so
// this layer shows exactly what it is given.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { CommentCreateIn, CommentOut, CommentUpdateIn, PaginatedComments } from "../../api/types";
import { COMMENT_LIST_PAGE_SIZE } from "../../config/ui";

export type CommentAudience = "instructor" | "panelist";

function basePath(audience: CommentAudience, checkRunId: number): string {
  return audience === "panelist" ? `/panel/check-runs/${checkRunId}/comments` : `/check-runs/${checkRunId}/comments`;
}

export function commentsKey(audience: CommentAudience, checkRunId: number) {
  return ["comments", audience, checkRunId] as const;
}

export function useComments(audience: CommentAudience, checkRunId: number) {
  return useQuery({
    queryKey: commentsKey(audience, checkRunId),
    queryFn: () => api.get<PaginatedComments>(`${basePath(audience, checkRunId)}?page_size=${COMMENT_LIST_PAGE_SIZE}`),
    enabled: Number.isInteger(checkRunId) && checkRunId > 0,
  });
}

function useRefresh(audience: CommentAudience, checkRunId: number) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: commentsKey(audience, checkRunId) });
    // The instructor's report counts comments.
    if (audience === "instructor") void queryClient.invalidateQueries({ queryKey: ["report", checkRunId] });
  };
}

export function useCreateComment(audience: CommentAudience, checkRunId: number) {
  const refresh = useRefresh(audience, checkRunId);
  return useMutation({
    mutationFn: (body: CommentCreateIn) => api.post<CommentOut>(basePath(audience, checkRunId), body),
    onSuccess: refresh,
  });
}

export function useUpdateComment(audience: CommentAudience, checkRunId: number) {
  const refresh = useRefresh(audience, checkRunId);
  return useMutation({
    mutationFn: ({ id, body }: { id: number; body: CommentUpdateIn }) =>
      api.patch<CommentOut>(`${basePath(audience, checkRunId)}/${id}`, body),
    onSuccess: refresh,
  });
}

export function useDeleteComment(audience: CommentAudience, checkRunId: number) {
  const refresh = useRefresh(audience, checkRunId);
  return useMutation({
    mutationFn: (id: number) => api.delete(`${basePath(audience, checkRunId)}/${id}`),
    onSuccess: refresh,
  });
}
