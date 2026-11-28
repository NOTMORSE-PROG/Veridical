// F1, screens4a/4e: text narrows records; only an explicit radio selects identity.
import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { validateSavedGroup, type SavedGroup } from "../api/groupAssignmentOutcome";
import type { CurrentGroup, GroupOut } from "../api/types";
import { ProposalActions } from "./GroupProposalFields";
import { isNoGroupName, NO_GROUP_LABEL } from "../domain/manuscriptLabel";
import { groupOwnerCurrent, ownedGroupQueryKey, readOwnedGroup, useGroupQueryOwner } from "./groupQueryOwner";

export const groupSecondary = "signal-button signal-button--secondary";
export const groupPrimary = "signal-button signal-button--primary";

export function SavedGroupFacts({ group }: { group: CurrentGroup }) {
  return <dl className="signal-text-body signal-copy-flow">
    <div><dt className="signal-text-strong">Group name</dt><dd className="signal-wrap">{isNoGroupName(group.name) ? NO_GROUP_LABEL : group.name}</dd></div>
    <div><dt className="signal-text-strong">Program</dt><dd>{group.program ?? "Not set"}</dd></div>
    <div><dt className="signal-text-strong">Group members</dt><dd>{group.member_names.length ? <ul>{group.member_names.map((name, index) => <li key={index} className="signal-wrap">{name}</li>)}</ul> : "No members recorded."}</dd></div>
    <div><dt className="signal-text-strong">Saved title</dt><dd className="signal-wrap">{group.title ?? "Not recorded"}</dd></div>
  </dl>;
}

function validateGroups(value: unknown): GroupOut[] {
  if (!Array.isArray(value)) throw new Error("Could not verify saved groups.");
  const ids = new Set<number>();
  for (const group of value) {
    if (!group || typeof group !== "object" || !Number.isSafeInteger(group.id) || group.id <= 0
      || ids.has(group.id) || typeof group.name !== "string" || !group.name.trim()
      || !(group.program === null || typeof group.program === "string")) throw new Error("Could not verify saved groups.");
    ids.add(group.id);
  }
  return value as GroupOut[];
}

export function SavedGroupFields({ active, locked, actionsTarget, onCancel, cancelLabel, onManual, onAssign, needsReview, onReviewed }: {
  active: boolean; locked: boolean; actionsTarget?: HTMLElement | null;
  onCancel: () => void; cancelLabel: string; onManual: () => void;
  onAssign: (reviewed: SavedGroup) => void;
  needsReview: boolean; onReviewed: () => void;
}) {
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [reviewed, setReviewed] = useState<SavedGroup | undefined>();
  const owner = useGroupQueryOwner();
  const explicitReviewPending = useRef(false);
  const searchId = useId();
  const listId = useId();
  const list = useQuery({ queryKey: ownedGroupQueryKey("groups", owner), queryFn: () => readOwnedGroup(owner, async () => validateGroups(await api.get<unknown>("/groups"))), enabled: active && groupOwnerCurrent(owner), retry: false });
  const details = useQuery({
    queryKey: ownedGroupQueryKey("saved-group", owner, selectedId),
    queryFn: () => readOwnedGroup(owner, async () => validateSavedGroup(await api.get<unknown>(`/groups/${selectedId}`), selectedId!)),
    enabled: active && selectedId !== null && groupOwnerCurrent(owner), retry: false,
  });
  useEffect(() => {
    if (!reviewed && details.isSuccess && !details.isFetching && details.data.id === selectedId) {
      setReviewed(structuredClone(details.data));
      if (explicitReviewPending.current) { explicitReviewPending.current = false; onReviewed(); }
    }
  }, [details.data, details.isFetching, details.isSuccess, onReviewed, reviewed, selectedId]);

  const needle = search.trim().toLocaleLowerCase();
  // The "Ungrouped" record is where manuscripts without a group wait; it is
  // never offered as a group to choose.
  const savedGroups = (list.data ?? []).filter((group) => !isNoGroupName(group.name));
  const results = savedGroups.filter((group) => `${group.name} ${group.program ?? ""}`.toLocaleLowerCase().includes(needle));
  return <section hidden={!active} inert={!active} className={active ? "signal-copy-flow" : "hidden"} aria-label="Saved group selection">
    <div className="signal-attached-flow">
      <label htmlFor={searchId} className="signal-text-strong">Search saved groups</label>
      <input id={searchId} type="search" value={search} disabled={locked} onChange={(event) => setSearch(event.target.value)} className="signal-input signal-input--auto" />
    </div>
    {list.isPending && <p role="status">Loading saved groups.</p>}
    {list.isError && <div role="alert" className="signal-text-error signal-attached-flow"><p>Could not load your saved groups.</p><button type="button" disabled={locked || list.isFetching} onClick={() => { void list.refetch(); }} className="signal-link-button">Try loading saved groups again</button></div>}
    {list.isSuccess && !savedGroups.length && <div className="signal-text-body signal-attached-flow"><p>No saved groups are available.</p><button type="button" disabled={locked} onClick={onManual} className="signal-link-button">Enter group details</button></div>}
    {list.isSuccess && savedGroups.length > 0 && <fieldset disabled={locked} className="signal-attached-flow">
      <legend className="signal-text-strong signal-gap-after">Choose a saved group</legend>
      {results.map((group) => <label key={group.id} className="signal-note signal-note--surface signal-inline-row signal-inline-row--start">
        <input type="radio" name={listId} value={group.id} checked={selectedId === group.id} onChange={() => { explicitReviewPending.current = true; setSelectedId(group.id); setReviewed(undefined); }} className="signal-gap-before" />
        <span className="signal-min-0 signal-wrap"><b>{group.name}</b>{" "}<span className="signal-text-help">{group.program ?? "Program not set"}</span></span>
      </label>)}
      {!results.length && <div className="signal-text-body signal-attached-flow"><p>No saved groups match this search.</p><button type="button" onClick={() => setSearch("")} className="signal-link-button">Clear search</button></div>}
    </fieldset>}
    {selectedId !== null && <section className="signal-note signal-note--neutral signal-copy-flow" aria-label="Selected saved group">
      <h3 className="signal-text-strong">Selected saved group</h3>
      {!reviewed && details.isFetching && <p role="status">Loading the selected group's details.</p>}
      {!reviewed && details.isError && <div role="alert" className="signal-text-error signal-attached-flow"><p>Could not load details for {savedGroups.find((group) => group.id === selectedId)?.name ?? "the selected group"}.</p><button type="button" disabled={locked || details.isFetching} onClick={() => { void details.refetch(); }} className="signal-link-button">Try loading selected group again</button></div>}
      {reviewed && <><SavedGroupFacts group={reviewed} /><p className="signal-text-help">This uses the saved group record. Its members, program and title will stay unchanged.</p></>}
      <button type="button" disabled={locked || details.isFetching} onClick={() => { explicitReviewPending.current = true; setReviewed(undefined); void details.refetch(); }} className="signal-link-button">Refresh selected group details</button>
    </section>}
    {active && <ProposalActions target={actionsTarget}>
      <button type="button" disabled={locked} onClick={onCancel} className={groupSecondary}>{cancelLabel}</button>
      <button type="button" disabled={locked || !reviewed || details.isFetching || needsReview} onClick={() => { if (active && !locked && reviewed && !needsReview) onAssign(reviewed); }} className={groupPrimary}>Assign to selected group</button>
    </ProposalActions>}
  </section>;
}
