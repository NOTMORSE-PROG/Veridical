// Student Outcomes screen (new, V-108, backend V-101, D-040). The outcome
// sets an instructor tags rubric criteria with, so the report can show each
// outcome's share of the rubric points. Nothing about any school's outcomes
// is built in: the sets are exactly what the instructor types or uploads.
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ApiError } from "../api/client";
import type { StudentOutcome, StudentOutcomeIn, StudentOutcomeSet } from "../api/types";
import { usePrograms } from "../dashboard/useDashboard";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import {
  DeleteOutcomeDialog, DeleteSetDialog, ImportDialog, ImportRules, OutcomeDialog, SetDialog, type OutcomeDraft,
} from "./OutcomeDialogs";
import {
  inUseTagCount, outcomeRowErrors, useCreateOutcomeSet, useDeleteOutcomeSet, useOutcomeSet, useOutcomeSets,
  useReplaceOutcomes, useUpdateOutcomeSet,
} from "./useOutcomes";

const SET_PARAM = "set";
const PURPOSE = "The outcomes your program reports on. Tag rubric criteria with them to see points per outcome.";

type Editing =
  | { kind: "add" }
  | { kind: "edit"; outcome: StudentOutcome }
  | { kind: "delete"; outcome: StudentOutcome; tagCount: number }
  | { kind: "new-set" }
  | { kind: "edit-set" }
  | { kind: "delete-set"; tagCount: number | null }
  | { kind: "import" };

function toInput(outcome: StudentOutcome): StudentOutcomeIn {
  return { id: outcome.id, code: outcome.code, title: outcome.title, description: outcome.description };
}

function errorText(error: unknown): string | null {
  if (!error) return null;
  const rows = outcomeRowErrors(error);
  if (rows.length) return rows.map((row) => row.message).join(" ");
  return error instanceof ApiError ? error.message : "Nothing was saved. Try again.";
}

export function StudentOutcomesPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Student Outcomes - VERIDICAL", headingRef);
  const sets = useOutcomeSets();
  const programs = usePrograms();
  const [searchParams, setSearchParams] = useSearchParams();
  const items = sets.data?.items ?? [];
  const requested = Number(searchParams.get(SET_PARAM)) || undefined;
  // A set just made or imported is selected before the list has read it
  // again; until then the address must not fall back to the first set.
  const [justCreated, setJustCreated] = useState<number | null>(null);
  const selectedId = items.some((item) => item.id === requested) || (requested !== undefined && requested === justCreated)
    ? requested : items[0]?.id;
  const set = useOutcomeSet(selectedId);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [status, setStatus] = useState("");
  const replace = useReplaceOutcomes(selectedId ?? 0);
  const createSet = useCreateOutcomeSet();
  const updateSet = useUpdateOutcomeSet(selectedId ?? 0);
  const deleteSet = useDeleteOutcomeSet();
  const tableHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!selectedId || requested === selectedId) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set(SET_PARAM, String(selectedId));
      return next;
    }, { replace: true });
  }, [selectedId, requested, setSearchParams]);

  function close() {
    setEditing(null);
    replace.reset();
    createSet.reset();
    updateSet.reset();
    deleteSet.reset();
  }

  function selectNewSet(id: number) {
    setJustCreated(id);
    selectSet(id);
  }

  function selectSet(id: number) {
    const next = new URLSearchParams(searchParams);
    next.set(SET_PARAM, String(id));
    setSearchParams(next);
  }

  function saveOutcomes(outcomes: StudentOutcomeIn[], message: string, force = false) {
    replace.mutate({ outcomes, force }, {
      onSuccess: (out) => {
        setStatus(out.removed_tag_count
          ? `${message} ${out.removed_tag_count} criterion ${out.removed_tag_count === 1 ? "tag was" : "tags were"} removed.`
          : message);
        close();
        tableHeadingRef.current?.focus();
      },
      onError: (error) => {
        // Criteria started using an outcome since the page loaded: ask again with the count.
        const count = inUseTagCount(error);
        if (count !== null && editing?.kind === "delete") setEditing({ ...editing, tagCount: count });
      },
    });
  }

  function saveDraft(current: StudentOutcomeSet, draft: OutcomeDraft) {
    const input = { code: draft.code, title: draft.title, description: draft.description || null };
    if (editing?.kind === "edit") {
      saveOutcomes(current.outcomes.map((item) => item.id === editing.outcome.id ? { ...input, id: item.id } : toInput(item)),
        `${draft.code} saved.`);
    } else {
      saveOutcomes([...current.outcomes.map(toInput), input], `${draft.code} added.`);
    }
  }

  function move(current: StudentOutcomeSet, outcome: StudentOutcome, delta: -1 | 1) {
    const list = [...current.outcomes];
    const index = list.findIndex((item) => item.id === outcome.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    replace.mutate({ outcomes: list.map(toInput) }, {
      onSuccess: () => setStatus(`${outcome.code} moved ${delta < 0 ? "up" : "down"}.`),
    });
  }

  const header = (
    <PageHeader
      title="Student Outcomes"
      headingRef={headingRef}
      purpose={<p>{PURPOSE}</p>}
      actions={items.length > 0 ? <>
        <Button variant="secondary" onClick={() => setEditing({ kind: "new-set" })}>New outcome set</Button>
        <Button variant="secondary" disabled={!set.data} onClick={() => setEditing({ kind: "add" })}>Add outcome</Button>
        <Button variant="primary" onClick={() => setEditing({ kind: "import" })}>Upload outcomes file</Button>
      </> : undefined}
    />
  );

  const dialogs = <>
    {editing?.kind === "import" && (
      <ImportDialog programs={programs.data ?? []} onClose={close} onImported={(created) => {
        setStatus(`${created.title} imported with ${created.outcomes.length} ${created.outcomes.length === 1 ? "outcome" : "outcomes"}.`);
        close();
        selectNewSet(created.id);
      }} />
    )}
    {editing?.kind === "new-set" && (
      <SetDialog set={null} programs={programs.data ?? []} busy={createSet.isPending} serverError={errorText(createSet.error)}
        onClose={close} onSave={(value) => createSet.mutate(value, {
          onSuccess: (created) => { setStatus(`${created.title} created.`); close(); selectNewSet(created.id); },
        })} />
    )}
    {set.data && editing?.kind === "edit-set" && (
      <SetDialog set={set.data} programs={programs.data ?? []} busy={updateSet.isPending} serverError={errorText(updateSet.error)}
        onClose={close} onSave={(value) => updateSet.mutate(value, {
          onSuccess: (saved) => { setStatus(`${saved.title} saved.`); close(); },
        })} />
    )}
    {set.data && editing?.kind === "delete-set" && (
      <DeleteSetDialog set={set.data} tagCount={editing.tagCount} busy={deleteSet.isPending}
        serverError={inUseTagCount(deleteSet.error) !== null ? null : errorText(deleteSet.error)}
        onClose={close}
        onConfirm={() => deleteSet.mutate({ id: set.data!.id, force: (editing.tagCount ?? 0) > 0 }, {
          onSuccess: (out) => {
            setStatus(`Outcome set deleted.${out.removed_tag_count ? ` ${out.removed_tag_count} criterion ${out.removed_tag_count === 1 ? "tag was" : "tags were"} removed.` : ""}`);
            close();
            setSearchParams(new URLSearchParams());
          },
          onError: (error) => {
            const count = inUseTagCount(error);
            if (count !== null) setEditing({ kind: "delete-set", tagCount: count });
          },
        })} />
    )}
    {set.data && (editing?.kind === "add" || editing?.kind === "edit") && (
      <OutcomeDialog outcome={editing.kind === "edit" ? editing.outcome : null} others={set.data.outcomes} busy={replace.isPending}
        serverError={errorText(replace.error)} onClose={close} onSave={(draft) => saveDraft(set.data!, draft)} />
    )}
    {set.data && editing?.kind === "delete" && (
      <DeleteOutcomeDialog outcome={editing.outcome} tagCount={editing.tagCount} busy={replace.isPending}
        serverError={inUseTagCount(replace.error) !== null ? null : errorText(replace.error)}
        onClose={close}
        onConfirm={() => saveOutcomes(set.data!.outcomes.filter((item) => item.id !== editing.outcome.id).map(toInput),
          `${editing.outcome.code} deleted.`, editing.tagCount > 0)} />
    )}
  </>;

  const statusLine = <p role="status" aria-live="polite" className={status ? "signal-field-hint" : "signal-visually-hidden"}>{status}</p>;

  if (sets.isPending) {
    return (
      <div className="signal-route signal-page-flow signal-outcomes">
        {header}
        <div className="signal-desk-loading" role="status" aria-busy="true"><span>Loading outcome sets</span><i /><i /></div>
      </div>
    );
  }
  if (sets.isError) {
    return (
      <div className="signal-route signal-page-flow signal-outcomes">
        {header}
        <Alert title="Outcomes could not be loaded" tone="error" role="alert">
          <p>Your work has not changed.</p>
          <Button variant="secondary" onClick={() => { void sets.refetch(); }}>Try again</Button>
        </Alert>
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="signal-route signal-page-flow signal-outcomes">
        {header}
        {statusLine}
        <Panel title="No outcomes yet" headingLevel={2} flow="none" className="signal-outcomes-first-use">
          <div className="signal-outcomes-first-use__grid">
            <div className="signal-copy-flow">
              <p>
                Outcome sets list what your program says its graduates can do. Tag rubric criteria with them, and each report
                shows how many of the rubric points every outcome received.
              </p>
              <p>Upload your program's outcomes as a file with three columns: code, title and description, or start an empty set and type them in.</p>
              <div className="signal-control-cluster">
                <Button variant="primary" onClick={() => setEditing({ kind: "import" })}>Upload outcomes file</Button>
                <Button variant="secondary" onClick={() => setEditing({ kind: "new-set" })}>Start an empty set</Button>
              </div>
            </div>
            <ImportRules />
          </div>
        </Panel>
        {dialogs}
      </div>
    );
  }

  const current = set.data;
  const taggedTotal = current?.outcomes.reduce((total, item) => total + item.tagged_criteria_count, 0) ?? 0;
  return (
    <div className="signal-route signal-page-flow signal-outcomes">
      {header}
      {statusLine}
      <div className="signal-outcomes__set-row">
        {items.length > 1 && (
          <div className="signal-form-field signal-outcomes__set-select">
            <label htmlFor="outcome-set-select">Outcome set</label>
            <select id="outcome-set-select" className="signal-input" value={selectedId} onChange={(event) => selectSet(Number(event.target.value))}>
              {items.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </div>
        )}
        {current && (
          <p className="signal-outcomes__facts">
            {items.length === 1 && <strong>{current.title}</strong>}
            <span>Program: {current.program ?? "Not set"}</span>
            <span>{current.outcomes.length} {current.outcomes.length === 1 ? "outcome" : "outcomes"}</span>
            <span>{taggedTotal} criterion {taggedTotal === 1 ? "tag" : "tags"}</span>
          </p>
        )}
        {current && (
          <div className="signal-control-cluster">
            <Button variant="quiet" onClick={() => setEditing({ kind: "edit-set" })}>Rename or change program</Button>
            <Button variant="danger-outline" onClick={() => setEditing({ kind: "delete-set", tagCount: taggedTotal || null })}>Delete set</Button>
          </div>
        )}
      </div>

      {set.isPending ? (
        <div className="signal-desk-loading" role="status" aria-busy="true"><span>Loading outcomes</span><i /><i /></div>
      ) : set.isError || !current ? (
        <Alert title="Outcomes could not be loaded" tone="error" role="alert">
          <p>Your work has not changed.</p>
          <Button variant="secondary" onClick={() => { void set.refetch(); }}>Try again</Button>
        </Alert>
      ) : (
        <Panel title={current.title} headingLevel={2} headingRef={tableHeadingRef} headingFocusable flush
          count={<span className="signal-field-hint">{current.outcomes.length} {current.outcomes.length === 1 ? "outcome" : "outcomes"}</span>}>
          {current.outcomes.length === 0 ? (
            <div className="signal-outcomes__empty">
              <p>This set has no outcomes yet. Add them one at a time, or upload a file as a new set.</p>
              <Button variant="secondary" onClick={() => setEditing({ kind: "add" })}>Add outcome</Button>
            </div>
          ) : (
            <div className="signal-points-table__scroll" role="region" aria-label={`Outcomes in ${current.title}`} tabIndex={0}>
              <table className="signal-points-table signal-outcomes-table">
                <caption className="signal-visually-hidden">Outcomes in {current.title}</caption>
                <thead>
                  <tr>
                    <th scope="col">Code</th>
                    <th scope="col">Title</th>
                    <th scope="col">Description</th>
                    <th scope="col">Criteria</th>
                    <th scope="col"><span className="signal-visually-hidden">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {current.outcomes.map((outcome, index) => (
                    <tr key={outcome.id}>
                      <th scope="row">{outcome.code}</th>
                      <td>{outcome.title}</td>
                      <td>{outcome.description || <span className="signal-field-hint">No description</span>}</td>
                      <td>{outcome.tagged_criteria_count}</td>
                      <td>
                        <div className="signal-control-cluster signal-outcomes-table__actions">
                          <Button variant="quiet" aria-label={`Edit ${outcome.code}`} onClick={() => setEditing({ kind: "edit", outcome })}>Edit</Button>
                          <Button variant="quiet" aria-label={`Move ${outcome.code} up`} disabled={index === 0 || replace.isPending}
                            onClick={() => move(current, outcome, -1)}>Move up</Button>
                          <Button variant="quiet" aria-label={`Move ${outcome.code} down`} disabled={index === current.outcomes.length - 1 || replace.isPending}
                            onClick={() => move(current, outcome, 1)}>Move down</Button>
                          <Button variant="quiet" aria-label={`Delete ${outcome.code}`}
                            onClick={() => setEditing({ kind: "delete", outcome, tagCount: outcome.tagged_criteria_count })}>Delete</Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}
      {replace.isError && !editing && <Alert title="The order could not be saved" tone="error" role="alert">{errorText(replace.error)}</Alert>}
      <p className="signal-field-hint">
        Tag criteria with these outcomes on each rubric's criteria screen. <ActionLink to="/rubric" variant="quiet">Open Rubrics</ActionLink>
      </p>
      {dialogs}
    </div>
  );
}
