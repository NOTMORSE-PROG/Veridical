// V-063 -- the auto-proposed group confirm form (design review spec,
// 2026-08-19). Presentational only, no Modal chrome of its own, so
// UploadManuscriptModal (opened right after upload) and
// GroupProposalDialog (reopened later, AC6) render the byte-identical
// form -- "dismiss now, decide later" only stays honest if both paths
// show the exact same thing.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../api/client";
import { StatusChip } from "../ui/StatusChip";
import { useGroupCollisionCheck, usePrograms } from "../dashboard/useDashboard";
import type { ConfirmGroupResponse, CurrentGroup, TitlePageProposal } from "../api/types";
import type { GroupProposalInput } from "../api/groupAssignmentOutcome";
import { fieldRefusal, formRefusal, isValidationRefusal, REFUSAL_NOTHING_CHANGED } from "../api/fieldRefusal";
import { GROUP_REQUEST_REFUSED } from "./groupRefusalCopy";
import { memberIdentity, normalizeName, type GroupDraft } from "./groupDraft";
import { instructorAnchor } from "../domain/sourceAnchor";
import { GROUP_TITLE_MAX_CHARS } from "../config/ui";

export interface GroupProposalController {
  // Fields are locked. Not the same as a request being sent: a refusal can
  // lock the form until the current assignment is read (BUG-562).
  isPending: boolean;
  /** A save is in flight. Defaults to isPending. */
  sending?: boolean;
  isSuccess: boolean;
  data?: ConfirmGroupResponse;
  error?: unknown;
  mutate: (body: GroupProposalInput) => void;
}

function RemoveIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <line x1="5" y1="5" x2="19" y2="19" />
      <line x1="19" y1="5" x2="5" y2="19" />
    </svg>
  );
}

function MergeIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 3v8a4 4 0 0 0 4 4h8" />
      <path d="M15 11l3 4-3 4" />
    </svg>
  );
}

function PlusCircleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}

interface MemberField {
  id: number;
  value: string;
  anchor: string | null;
  edited: boolean;
}

let memberFieldSeq = 0;

/** V-080: the form keeps its handlers while a task sheet can place its one
 * action set in a footer outside the scrolling content. */
export function ProposalActions({ target, children }: { target?: HTMLElement | null; children: ReactNode }) {
  const actions = <div className="signal-group-proposal__actions">{children}</div>;
  return target ? createPortal(actions, target) : actions;
}
function newMemberField(value: string, anchor: string | null): MemberField {
  memberFieldSeq += 1;
  return { id: memberFieldSeq, value, anchor, edited: anchor === null };
}

export function GroupProposalFields({
  proposal,
  onDone,
  actionsTarget,
  currentGroup,
  expectedGroupId,
  confirm,
  active = true,
  onUseSaved,
  manualEntry = false,
  cancelLabel,
  draft,
}: {
  manuscriptId: number;
  proposal: TitlePageProposal;
  /** `null` = the instructor skipped without confirming anything. */
  onDone: (result: ConfirmGroupResponse | null) => void;
  actionsTarget?: HTMLElement | null;
  currentGroup?: CurrentGroup;
  expectedGroupId: number | null;
  confirm: GroupProposalController;
  active?: boolean;
  onUseSaved?: () => void;
  manualEntry?: boolean;
  cancelLabel?: string;
  /** What the instructor typed before a save that failed or was not confirmed. */
  draft?: GroupDraft;
}) {
  const { data: programs } = usePrograms();
  const programFieldId = useId();
  const sending = confirm.sending ?? confirm.isPending;

  const [groupName, setGroupName] = useState(draft?.group_name ?? currentGroup?.name ?? proposal.short_name?.value ?? "");
  // The title page is read automatically and can be wrong (a chapter heading
  // taken for the title), so the instructor can correct it before saving.
  const [title, setTitle] = useState(draft?.title ?? proposal.title?.value ?? "");
  const [titleEdited, setTitleEdited] = useState(Boolean(draft?.title));
  const titleId = useId();
  const [groupNameEdited, setGroupNameEdited] = useState(draft !== undefined || currentGroup !== undefined || proposal.short_name === null);
  // BUG-551: the members that were sent, in order, and which refused fields
  // have been changed since.
  const sentMemberIds = useRef<number[]>([]);
  const memberInputRefs = useRef(new Map<number, HTMLInputElement>());
  const [editedSinceRefusal, setEditedSinceRefusal] = useState<ReadonlySet<string>>(() => new Set());
  const groupNameRefusal = editedSinceRefusal.has("group_name") ? null : fieldRefusal(confirm.error, "group_name");
  const memberRefusals = new Map<number, string>();
  // Whether any refused name has a field on this form, edited since or not.
  let namesPlaced = groupNameRefusal !== null || (isValidationRefusal(confirm.error) && confirm.error.fieldMessages.has("group_name"));
  if (isValidationRefusal(confirm.error)) {
    for (const [field, message] of confirm.error.fieldMessages) {
      const match = /^member_names\.(\d+)$/.exec(field);
      const id = match ? sentMemberIds.current[Number(match[1])] : undefined;
      if (id === undefined) continue;
      namesPlaced = true;
      if (!editedSinceRefusal.has(`member:${id}`)) memberRefusals.set(id, message);
    }
  }
  const firstRefusal = groupNameRefusal ? "group_name" : [...memberRefusals.keys()][0] ?? null;
  useEffect(() => {
    if (firstRefusal === null) return;
    (firstRefusal === "group_name" ? groupNameRef.current : memberInputRefs.current.get(firstRefusal))?.focus();
    // Only when a refusal arrives, not as the instructor edits.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [confirm.error]);
  const [members, setMembers] = useState<MemberField[]>(() =>
    draft ? draft.member_names.map((name) => newMemberField(name, null))
      : currentGroup ? currentGroup.member_names.map((name) => newMemberField(name, null))
      : proposal.members.map((m) => newMemberField(m.value, m.anchor)),
  );
  const [programId, setProgramId] = useState<number | null>(draft ? draft.program_id : currentGroup?.program_id ?? null);
  const [programEdited, setProgramEdited] = useState(draft !== undefined);
  const [attempted, setAttempted] = useState(false);

  const groupNameRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const addMemberRef = useRef<HTMLButtonElement>(null);
  const removeButtonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const [pendingFocus, setPendingFocus] = useState<"add" | number | null>(null);
  const groupNameId = useId();
  const groupNameErrId = useId();

  // Resolve the proposed program's NAME to an id once the program list
  // has loaded -- the proposal only ever carries a name (what the degree
  // line said), never an id.
  useEffect(() => {
    if (currentGroup || !programs || proposal.program === null || programEdited) return;
    const match = programs.find((p) => p.name === proposal.program!.value);
    if (match) setProgramId(match.id);
    // BUG-086: deliberately fires only when the program LIST changes --
    // `proposal.program`/`programEdited` are read as a one-shot gate at
    // that moment (correct, since closures capture the render's live
    // value whenever this effect actually re-fires); listing them would
    // re-run this resolution on every keystroke of an unrelated field.
    // The OLD `eslint-disable` comment here suppressed nothing (eslint
    // isn't installed; oxlint is, and DOES enforce this rule -- confirmed
    // live). This is oxlint's own real directive syntax, verified to
    // suppress it.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [programs]);

  useEffect(() => {
    if (confirm.isSuccess) bannerRef.current?.focus();
  }, [confirm.isSuccess]);

  // Owner's call (2026-08-19), after backend review's review: rule 3 of
  // the matching rule (ticket's DECIDED section) says a same-short-name-
  // zero-overlap collision must be PROPOSED to the instructor, not
  // silently applied -- this is what surfaces that proposal WHILE they're
  // still editing, instead of only disclosing it after confirming via a
  // disambiguating suffix. Debounced (same manual setTimeout pattern
  // `RerunModal.tsx` already uses) so typing a member name doesn't fire
  // the check on every keystroke.
  const [debouncedCollisionCheck, setDebouncedCollisionCheck] = useState({
    name: groupName,
    members: members.map((m) => m.value),
  });
  useEffect(() => {
    const handle = setTimeout(() => {
      setDebouncedCollisionCheck({ name: groupName, members: members.map((m) => m.value) });
    }, 400);
    return () => clearTimeout(handle);
  }, [groupName, members]);
  const collisionCheck = useGroupCollisionCheck(
    debouncedCollisionCheck.name,
    debouncedCollisionCheck.members,
    currentGroup?.id,
  );
  const showCollisionWarning = collisionCheck.data?.collision === true && !confirm.isSuccess;
  const unchanged = currentGroup !== undefined
    && normalizeName(groupName) === normalizeName(currentGroup.name)
    && JSON.stringify(memberIdentity(members.map((m) => m.value))) === JSON.stringify(memberIdentity(currentGroup.member_names))
    && programId === currentGroup.program_id;

  // UX review (V-063 review): removing a member row used to strand focus
  // at <body> -- BUG-054's same "a control that unmounts mid-interaction
  // must hand focus somewhere real" rule, recurring here in a brand-new
  // component. Deferred to an effect because the target (the next
  // member's remove button, or "Add member" if none remain) only exists
  // in the DOM after `members` has re-rendered.
  useEffect(() => {
    if (pendingFocus === null) return;
    if (pendingFocus === "add") {
      addMemberRef.current?.focus();
    } else {
      removeButtonRefs.current.get(pendingFocus)?.focus();
    }
    setPendingFocus(null);
  }, [pendingFocus, members]);

  const invalid = attempted && groupName.trim() === "";
  const proposedProgramUnmatched =
    !programEdited &&
    proposal.program !== null &&
    programs !== undefined &&
    !programs.some((p) => p.name === proposal.program!.value);

  function updateMember(id: number, value: string) {
    setMembers((prev) => prev.map((m) => (m.id === id ? { ...m, value, edited: true } : m)));
  }

  function removeMember(id: number) {
    setMembers((prev) => {
      const idx = prev.findIndex((m) => m.id === id);
      const next = prev.filter((m) => m.id !== id);
      setPendingFocus(next.length === 0 ? "add" : next[Math.min(idx, next.length - 1)].id);
      return next;
    });
  }

  function addMember() {
    setMembers((prev) => [...prev, newMemberField("", null)]);
  }

  function clearAll() {
    setGroupName("");
    setGroupNameEdited(true);
    setMembers([]);
    setProgramId(null);
    setProgramEdited(true);
    setTitle("");
    setTitleEdited(true);
    groupNameRef.current?.focus();
  }

  function handleConfirm() {
    setAttempted(true);
    if (!active || confirm.isPending || unchanged) return;
    const trimmedName = groupName.trim();
    if (trimmedName === "") {
      groupNameRef.current?.focus();
      return;
    }
    const sent = members.filter((m) => m.value.trim().length > 0);
    const memberNames = sent.map((m) => m.value.trim());
    // Blank members are not sent, so the server's member_names.N counts only
    // these; keep which on-screen member each one was.
    sentMemberIds.current = sent.map((m) => m.id);
    setEditedSinceRefusal(new Set());
    // Deliberately no onSuccess callback here -- `onDone` fires only when
    // the instructor clicks "Done" on the terminal banner below, so they
    // always see WHICH outcome happened (matched vs created) before this
    // form goes away.
    confirm.mutate({
      group_name: trimmedName,
      member_names: memberNames,
      program_id: programId,
      // The title as the instructor left it; an existing group keeps its
      // saved title, which the server never overwrites.
      title: currentGroup ? currentGroup.title : title.trim() || null,
      expected_group_id: expectedGroupId,
    });
  }

  // A refusal of a name is shown at that name; the form's own line is for
  // anything else that went wrong.
  const serverError = namesPlaced ? null
    : isValidationRefusal(confirm.error) ? formRefusal(confirm.error, [], GROUP_REQUEST_REFUSED)
    : confirm.error instanceof ApiError
      ? confirm.error.message
      : confirm.error
        ? "Could not save this group. Check your connection and try again."
        : null;

  if (confirm.isSuccess && confirm.data) {
    const result = confirm.data;
    return (
      <div hidden={!active} inert={!active} className={active ? "signal-copy-flow" : "hidden"}>
        <div
          ref={bannerRef}
          tabIndex={-1}
          role="status"
          className={
            result.matched
              ? "signal-note signal-note--info signal-inline-row"
              : "signal-note signal-note--success signal-inline-row"
          }
        >
          {result.matched ? <MergeIcon /> : <PlusCircleIcon />}
          {result.outcome === "unchanged" ? (
            <>Assignment unchanged: <b>{result.group_label}</b>.</>
          ) : result.matched ? (
            <>
              Assigned to an existing group: <b>{result.group_label}</b>. The submitted name
              matches a name recorded for this group, and at least one submitted member name
              matches its records.
            </>
          ) : (
            <>
              Created a new group: <b>{result.group_label}</b>.
            </>
          )}
        </div>
        <dl className="signal-text-body signal-attached-flow">
          <div><dt className="signal-text-strong">Assigned group</dt><dd className="signal-wrap">{result.group_label}</dd></div>
          <div><dt className="signal-text-strong">Saved program</dt><dd>{result.program ?? "Not set"}</dd></div>
          <div><dt className="signal-text-strong">Saved title</dt><dd className="signal-wrap">{result.title ?? "Not recorded"}</dd></div>
        </dl>
        {active && <ProposalActions target={actionsTarget}>
          <button
            type="button"
            onClick={() => onDone(result)}
            className="signal-button signal-button--primary"
          >
            Done
          </button>
        </ProposalActions>}
      </div>
    );
  }

  return (
    <div hidden={!active} inert={!active} className={active ? "signal-group-proposal" : "hidden"}>
      {/* A restored draft replaces the note about where the fields came from. */}
      {draft ? (
        <p id={`${groupNameErrId}-draft`} className="signal-text-label">
          {draft.refused
            ? "These are the details you entered last time. They were not saved. Check them before confirming."
            : "These are the details you entered last time. They may not have been saved, so check them before confirming."}
        </p>
      ) : currentGroup ? (
        <p className="signal-text-help">
          These fields start from the current group record. Changing them can assign this manuscript
          to another group or create a separate group. Other manuscripts are not edited here.
        </p>
      ) : manualEntry ? (
        <p className="signal-text-help">Enter the group details for this manuscript.</p>
      ) : proposal.extraction_failed ? (
        <p role="status" className="signal-note signal-note--caution">
          Group details could not be extracted. Enter them here, or use a saved group.
        </p>
      ) : (
        <p className="signal-text-help">
          These details were read from the manuscript's title page. Check them before assigning
          this manuscript to a group.
        </p>
      )}

      <p className="signal-text-help">
        The program and title shown here are saved only when a new group is created.
        Matching an existing group keeps its saved program and title unchanged.
      </p>

      {currentGroup ? currentGroup.title && (
        <p className="signal-text-help signal-wrap">
          Saved title: <span className="signal-text-body">{currentGroup.title}</span>
        </p>
      ) : (
        <div className="signal-group-proposal__field">
          <label htmlFor={titleId} className="signal-text-label">Capstone title</label>
          <input id={titleId} type="text" value={title} maxLength={GROUP_TITLE_MAX_CHARS} disabled={confirm.isPending}
            onChange={(event) => { setTitle(event.target.value); setTitleEdited(true); }} className="signal-input" />
          {!titleEdited && proposal.title ? (
            <span className="signal-text-help">Read from the title page ({instructorAnchor(proposal.title.anchor)}). Correct it if it is wrong.</span>
          ) : titleEdited && proposal.title ? (
            <span className="signal-text-help">Edited.</span>
          ) : (
            <span className="signal-text-help">Not found on the title page. Enter it if you know it.</span>
          )}
        </div>
      )}

      <div className="signal-group-proposal__identity" data-has-program={Boolean(programs?.length)}>
        <div className="signal-group-proposal__field">
          <label htmlFor={groupNameId} className="signal-text-label">
            Group name
          </label>
          <input
            ref={groupNameRef}
            id={groupNameId}
            type="text"
            value={groupName}
            maxLength={200}
            placeholder="e.g. VERIDICAL"
            disabled={confirm.isPending}
            aria-invalid={invalid || groupNameRefusal ? "true" : undefined}
            aria-describedby={[draft && `${groupNameErrId}-draft`, invalid ? groupNameErrId : groupNameRefusal ? `${groupNameErrId}-refusal` : null].filter(Boolean).join(" ") || undefined}
            onChange={(event) => {
              setGroupName(event.target.value);
              setGroupNameEdited(true);
              setEditedSinceRefusal((current) => new Set([...current, "group_name"]));
            }}
            className="signal-input"
            data-invalid={invalid || groupNameRefusal ? "true" : undefined}
          />
          {currentGroup ? null : !groupNameEdited && proposal.short_name ? (
            <StatusChip tone="neutral" icon="location">{instructorAnchor(proposal.short_name.anchor)}</StatusChip>
          ) : groupNameEdited && proposal.short_name ? (
            <span className="signal-text-help">Edited.</span>
          ) : !proposal.short_name ? (
            <span className="signal-text-help">Not found on the title page. Enter it yourself.</span>
          ) : null}
          {invalid && (
            <p id={groupNameErrId} className="signal-text-warning">
              Enter a group name before confirming.
            </p>
          )}
          {!invalid && groupNameRefusal && (
            <p id={`${groupNameErrId}-refusal`} className="signal-field-error">{groupNameRefusal} {REFUSAL_NOTHING_CHANGED}</p>
          )}
        </div>

        {programs && programs.length > 0 && (
          <div className="signal-group-proposal__field">
            <label htmlFor={programFieldId} className="signal-text-label">Program</label>
            <select
              id={programFieldId}
              value={programId ?? ""}
              disabled={confirm.isPending}
              onChange={(event) => {
                setProgramId(event.target.value === "" ? null : Number(event.target.value));
                setProgramEdited(true);
              }}
              className="signal-input"
            >
              <option value="">Not set</option>
              {programs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {currentGroup ? null : programEdited ? (
              <span className="signal-text-help">Entered manually.</span>
            ) : proposal.program === null ? (
              <span className="signal-text-help">Not found on the title page.</span>
            ) : proposedProgramUnmatched ? (
              <p className="signal-text-help">
                VERIDICAL read the degree as "{proposal.program.value}" but that isn't a program
                you've set up. Choose one, or leave as Not set.
              </p>
            ) : (
              <StatusChip tone="neutral" icon="location">{instructorAnchor(proposal.program.anchor)}</StatusChip>
            )}
          </div>
        )}
      </div>

      <div className="signal-group-proposal__field">
        <span className="signal-text-label">Group members</span>
        {members.length === 0 && (
          <p className="signal-text-help">{currentGroup ? "No members recorded." : "No members found on the title page."}</p>
        )}
        {members.map((m, i) => (
          <div key={m.id} className="signal-group-proposal__member">
            <input
              ref={(el) => { if (el) memberInputRefs.current.set(m.id, el); else memberInputRefs.current.delete(m.id); }}
              type="text"
              value={m.value}
              maxLength={200}
              disabled={confirm.isPending}
              aria-label={`Group member ${i + 1} name`}
              aria-invalid={memberRefusals.has(m.id) ? "true" : undefined}
              aria-describedby={memberRefusals.has(m.id) ? `${groupNameErrId}-member-${m.id}` : undefined}
              onChange={(event) => { updateMember(m.id, event.target.value); setEditedSinceRefusal((current) => new Set([...current, `member:${m.id}`])); }}
              className="signal-input signal-grow"
            />
            {memberRefusals.has(m.id) && <p id={`${groupNameErrId}-member-${m.id}`} className="signal-field-error signal-group-proposal__member-error">{memberRefusals.get(m.id)} {REFUSAL_NOTHING_CHANGED}</p>}
            <span className="signal-group-proposal__member-note">
              {!m.edited && m.anchor ? (
                <StatusChip tone="neutral" icon="location">{instructorAnchor(m.anchor)}</StatusChip>
              ) : (
                <span className="signal-text-help signal-nowrap">
                  {m.anchor ? "Edited" : "Added manually"}
                </span>
              )}
            </span>
            <button
              type="button"
              ref={(el) => {
                if (el) removeButtonRefs.current.set(m.id, el);
                else removeButtonRefs.current.delete(m.id);
              }}
              disabled={confirm.isPending}
              aria-label={`Remove ${m.value || "this member"}`}
              onClick={() => removeMember(m.id)}
              className="signal-icon-button signal-no-shrink"
            >
              <RemoveIcon />
            </button>
          </div>
        ))}
        <button
          type="button"
          ref={addMemberRef}
          disabled={confirm.isPending}
          onClick={addMember}
          className="signal-note signal-note--neutral signal-inline-row signal-fit"
        >
          Add member
        </button>
      </div>

      {!currentGroup && proposal.adviser && (
        <p className="signal-text-help">
          Adviser: {proposal.adviser.value} <StatusChip tone="neutral" icon="location">{instructorAnchor(proposal.adviser.anchor)}</StatusChip>
        </p>
      )}

      {showCollisionWarning && (
        <p role="status" className="signal-note signal-note--caution">
          A group named "{collisionCheck.data?.existing_group_name}" already exists, but none of
          these members match its records. Confirming will create this as a separate, new group.
          If this is actually the same team, check the member names for a typo or a naming
          difference before confirming.
          {onUseSaved && <> <button type="button" disabled={confirm.isPending} onClick={onUseSaved} className="signal-link-button">Use a saved group</button></>}
        </p>
      )}

      {!currentGroup && !proposal.extraction_failed && (groupName || members.length > 0 || programId !== null) && (
        <button
          type="button"
          disabled={confirm.isPending}
          onClick={clearAll}
          className="signal-link-button"
        >
          None of this is right. Clear and enter manually.
        </button>
      )}

      {serverError && (
        <p role="alert" className="signal-text-warning">
          <span className="signal-visually-hidden">Error: </span>
          {serverError}
        </p>
      )}

      {active && <ProposalActions target={actionsTarget}>
        <button
          type="button"
          disabled={sending}
          onClick={() => onDone(null)}
          className="signal-button signal-button--secondary"
        >
          {cancelLabel ?? (currentGroup ? "Cancel" : "Skip for now")}
        </button>
        <button
          type="button"
          disabled={confirm.isPending || unchanged}
          aria-busy={sending ? "true" : undefined}
          onClick={handleConfirm}
          className="signal-button signal-button--primary"
        >
          {sending ? "Confirming." : "Confirm assignment"}
        </button>
      </ProposalActions>}
    </div>
  );
}
