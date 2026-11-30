// F1, screen 4e: correct a saved group's name or title. A title read wrongly
// from the title page ("Chapter 1: Introduction") otherwise stays on every
// report. Members and program are changed by assigning manuscripts, as before.
import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "../api/client";
import type { CurrentGroup, GroupUpdateIn } from "../api/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { SignalIcon } from "../ui/icons";
import { GROUP_NAME_MAX_CHARS, GROUP_TITLE_MAX_CHARS } from "../config/ui";
import { GROUP_EDIT_COPY, useEditGroup } from "./groupEdit";

/** An icon button that opens the form; the form replaces the facts while open. */
export function GroupEditButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="secondary" onClick={onClick}>
      <SignalIcon name="pencil" size={16} />
      <span>{GROUP_EDIT_COPY.edit}</span>
    </Button>
  );
}

export function GroupDetailsEdit({ group, onDone }: { group: CurrentGroup; onDone: (saved: boolean) => void }) {
  const base = useId();
  const [name, setName] = useState(group.name);
  const [title, setTitle] = useState(group.title ?? "");
  const [tried, setTried] = useState(false);
  const edit = useEditGroup(group.id);
  const nameMissing = !name.trim();
  const error = edit.error instanceof ApiError ? edit.error.message : edit.error ? String(edit.error) : null;

  function save() {
    setTried(true);
    if (nameMissing) return;
    const body: GroupUpdateIn = {};
    if (name.trim() !== group.name) body.name = name.trim();
    if (title.trim() !== (group.title ?? "")) body.title = title.trim();
    if (Object.keys(body).length === 0) {
      onDone(false);
      return;
    }
    edit.mutate(body, { onSuccess: () => onDone(true) });
  }

  return (
    <form className="signal-copy-flow" aria-label={GROUP_EDIT_COPY.edit} onSubmit={(event) => { event.preventDefault(); save(); }}>
      <label className="signal-form-field" htmlFor={`${base}-name`}>
        <span>{GROUP_EDIT_COPY.name}</span>
        <input id={`${base}-name`} className="signal-input" value={name} maxLength={GROUP_NAME_MAX_CHARS}
          aria-invalid={tried && nameMissing} aria-describedby={tried && nameMissing ? `${base}-name-error` : undefined}
          disabled={edit.isPending} onChange={(event) => setName(event.target.value)} />
      </label>
      {tried && nameMissing && <p id={`${base}-name-error`} className="signal-field-error">{GROUP_EDIT_COPY.nameRequired}</p>}
      <label className="signal-form-field" htmlFor={`${base}-title`}>
        <span>{GROUP_EDIT_COPY.title}</span>
        <textarea id={`${base}-title`} className="signal-input" rows={2} value={title} maxLength={GROUP_TITLE_MAX_CHARS}
          aria-describedby={`${base}-title-hint`} disabled={edit.isPending} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <p id={`${base}-title-hint`} className="signal-field-hint">{GROUP_EDIT_COPY.titleHint}</p>
      {error && <p role="alert" className="signal-field-error">{error}</p>}
      <div className="signal-control-cluster">
        <Button type="submit" variant="primary" disabled={edit.isPending}>{edit.isPending ? GROUP_EDIT_COPY.saving : GROUP_EDIT_COPY.save}</Button>
        <Button type="button" variant="secondary" disabled={edit.isPending} onClick={() => onDone(false)}>{GROUP_EDIT_COPY.cancel}</Button>
      </div>
    </form>
  );
}

/** The same form in a dialog, for screens that show a group without its
 * saved details (the Panel page). It reads the saved group first. */
export function GroupEditDialog({ groupId, onClose }: { groupId: number; onClose: () => void }) {
  const group = useQuery({
    queryKey: ["saved-group", "edit", groupId],
    queryFn: () => api.get<CurrentGroup>(`/groups/${groupId}`),
  });
  return (
    <Dialog title={GROUP_EDIT_COPY.edit} onClose={onClose} initialFocus="first-field">
      {group.isPending && <p role="status" className="signal-text-help">Loading group details.</p>}
      {group.isError && <p role="alert" className="signal-field-error">Could not load this group's details.</p>}
      {group.data && <GroupDetailsEdit group={group.data} onDone={() => onClose()} />}
    </Dialog>
  );
}
