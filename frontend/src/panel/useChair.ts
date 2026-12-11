// Naming a group's chair (D-043). The chair is one active panelist on the
// group's panel who records the group's result; the instructor only names
// who it is. Naming someone replaces the earlier chair in one step.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type { GroupPanelOut } from "../api/types";
import { groupPanelKey } from "./usePanel";

/** Sends the chair, or null to leave the group without one. A refused or
 * conflicting save reloads everything that shows the chair, so the page
 * never keeps drawing a chair the server does not have. */
export function useSetGroupChair(groupId: number) {
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["panel"] });
    void queryClient.invalidateQueries({ queryKey: ["report"] });
    void queryClient.invalidateQueries({ queryKey: ["stats"] });
    void queryClient.invalidateQueries({ queryKey: ["manuscripts"] });
  };
  return useMutation({
    mutationFn: (panelistId: number | null) => api.put<GroupPanelOut>(`/groups/${groupId}/panel/chair`, { panelist_id: panelistId }),
    onSuccess: (panel) => {
      queryClient.setQueryData(groupPanelKey(groupId), panel);
    },
    onSettled: refresh,
  });
}
