// An invite state chip: icon and word, never colour alone.
import type { PanelistOut } from "../api/types";
import { StatusChip } from "../ui/StatusChip";
import { inviteLook } from "./panelWords";

export function InviteChip({ panelist }: { panelist: PanelistOut }) {
  const look = inviteLook(panelist);
  return <StatusChip tone={look.tone} icon={look.icon}>{look.word}</StatusChip>;
}
