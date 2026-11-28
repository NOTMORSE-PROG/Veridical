// BUG-560: group details the instructor typed survive a save that failed or
// could not be confirmed, so closing the form does not mean retyping a whole
// group. Kept for this tab only, per instructor and manuscript.
export interface GroupDraft {
  group_name: string;
  member_names: string[];
  program_id: number | null;
  // The capstone title as typed; absent in drafts kept before it could be edited.
  title?: string | null;
  // The server definitely refused the save (so nothing was saved), as
  // opposed to a result that could not be confirmed.
  refused: boolean;
}

const key = (actorId: number, manuscriptId: number) => `veridical.group-draft.v1.${actorId}.${manuscriptId}`;

export function readGroupDraft(actorId: number | undefined, manuscriptId: number): GroupDraft | null {
  if (actorId === undefined) return null;
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(key(actorId, manuscriptId)) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const draft = value as Partial<GroupDraft>;
    if (typeof draft.group_name !== "string" || !Array.isArray(draft.member_names)
      || !draft.member_names.every((name) => typeof name === "string")
      || !(draft.program_id === null || Number.isSafeInteger(draft.program_id))) return null;
    return {
      group_name: draft.group_name, member_names: draft.member_names, program_id: draft.program_id ?? null,
      title: typeof draft.title === "string" ? draft.title : null, refused: draft.refused === true,
    };
  } catch {
    return null;
  }
}

export function keepGroupDraft(actorId: number, manuscriptId: number, draft: GroupDraft) {
  try { window.sessionStorage.setItem(key(actorId, manuscriptId), JSON.stringify(draft)); } catch { /* Not kept on this device. */ }
}

export function clearGroupDraft(actorId: number | undefined, manuscriptId: number) {
  if (actorId === undefined) return;
  try { window.sessionStorage.removeItem(key(actorId, manuscriptId)); } catch { /* Nothing to clear. */ }
}

// How a group name compares: spacing and letter case do not make a new name.
export function normalizeName(value: string) {
  return value.replace(/[ \t\n\r\f\v]+/g, " ").replace(/^ +| +$/g, "").toLowerCase();
}

export function memberIdentity(names: string[]) {
  return [...new Set(names.filter((name) => name.trim()).map(normalizeName))].sort();
}

// The record read back is exactly what was typed, so the save happened and
// there is nothing left to restore. A matching name alone is not enough: the
// usual change keeps the name and edits members or program.
export function draftWasSaved(draft: GroupDraft, group: { name: string; member_names: string[]; program_id: number | null }) {
  return normalizeName(group.name) === normalizeName(draft.group_name)
    && JSON.stringify(memberIdentity(group.member_names)) === JSON.stringify(memberIdentity(draft.member_names))
    && group.program_id === draft.program_id;
}
