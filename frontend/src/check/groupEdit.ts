// F1: correcting a saved group's name or title. Shared by the group details
// dialog (Manuscripts) and the Panel page.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type { CurrentGroup, GroupUpdateIn } from "../api/types";

export const GROUP_EDIT_COPY = {
  edit: "Edit name and title",
  name: "Group name",
  title: "Capstone title",
  titleHint: "Reports show this title. Leave it empty if there is none.",
  save: "Save",
  saving: "Saving",
  cancel: "Cancel",
  nameRequired: "Enter a group name.",
  saved: "Group details saved.",
} as const;

// Every cached view that prints a group's name or title.
const GROUP_VIEWS = ["manuscript-group", "groups", "saved-group", "manuscripts", "report", "stats", "panel", "audit"];

export function useEditGroup(groupId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: GroupUpdateIn) => api.patch<CurrentGroup>(`/groups/${groupId}`, body),
    onSuccess: () => queryClient.invalidateQueries({
      predicate: (query) => typeof query.queryKey[0] === "string" && GROUP_VIEWS.includes(query.queryKey[0]),
    }),
  });
}
