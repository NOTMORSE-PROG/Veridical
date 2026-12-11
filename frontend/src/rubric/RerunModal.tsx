// V-041 (Flow E, screen 4n) — re-run manuscripts against a newly
// activated rubric version. Bulk multi-select + sequential submission
// with real per-item status (never a fake aggregate percentage, charter
// rule 3) -- design review spec, 2026-08-14.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../api/client";
import type { ManuscriptListItem, RubricListItem } from "../api/types";
import { useCreateCheckRun, useManuscripts, useRerunEstimate } from "../check/useCheckRun";
import { Dialog } from "../ui/Dialog";
import { RERUN_FROM_RUBRIC_COPY } from "./rubricCopy";
import { StatusChip } from "../ui/StatusChip";
import { manuscriptIdentity } from "../domain/manuscriptLabel";
import { RUNNING_STATUSES, manuscriptStatus } from "../domain/manuscriptStatus";
import { isRubricEligibleForProgram } from "../domain/rubricEligibility";
import { useRubricFamilies } from "./useRubric";
import { formatDate } from "../domain/localDate";
import { rerunRubricSet, sameRubricSet, type RerunRubricSet } from "../check/rubricSelection";

function SpinnerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="signal-spin">
      <path d="M20 12a8 8 0 1 0-2.5 5.8" />
      <path d="M20 8v4h-4" />
    </svg>
  );
}

type RowState =
  | { status: "waiting" }
  | { status: "submitting" }
  | { status: "submitted"; runId: number }
  | { status: "failed"; message: string };

interface RerunModalProps {
  onClose: () => void;
  /** Preselects these ids once each is confirmed present in the loaded
   * eligible list -- avoids a race with the picker query's own load. */
  initialManuscriptIds?: number[];
  /** Opened from the Rubrics page: the title says what the action does and
   * one line says what happens to the earlier reports. */
  fromRubric?: boolean;
}

export function RerunModal({ onClose, initialManuscriptIds, fromRubric = false }: RerunModalProps) {
  const { data: manuscripts, isPending: manuscriptsPending, isError: manuscriptsError, refetch } = useManuscripts();
  const { data: families, isPending: familiesPending } = useRubricFamilies();
  const activeFamily = (families ?? []).find((f) => f.is_active);

  // UX review finding (P1, live-reproduced against real seeded data with
  // two simultaneously-active rubric families): a manuscript whose
  // latest done run was under a COMPLETELY UNRELATED format must never
  // be treated as eligible here -- without this filter it defaulted to
  // selected and could silently submit for grading against a rubric it
  // was never checked against, burning real quota (D-001) with nothing
  // in the row to warn the instructor. Manuscripts done under an EARLIER
  // VERSION OF THE SAME FAMILY remain eligible (the whole point of this
  // ticket); "same family" is the only thing that changes.
  //
  // V-064 (AC5): the SAME class of exclusion, extended to program --
  // silently proceeding here is exactly the client-side gap V-041 itself
  // found once already (a server-side fix alone wasn't enough). A
  // manuscript's program can change AFTER its last check ran under this
  // family (ticket edge case) without a real submission ever reaching
  // the mismatched-program server guard, so this must be checked here
  // too, not just trusted to the create-check-run endpoint.
  const eligible = useMemo(
    () =>
      (manuscripts ?? []).filter(
        (m) =>
          !m.purged_at &&
          m.latest_done_check_run_id !== null &&
          m.latest_done_rubric_family_id !== null &&
          m.latest_done_rubric_family_id === activeFamily?.rubric_family_id &&
          isRubricEligibleForProgram(m.program, activeFamily?.programs) &&
          !(m.latest_check_run_status && RUNNING_STATUSES.has(m.latest_check_run_status)),
      ),
    [manuscripts, activeFamily],
  );

  const [selectedIds, setSelected] = useState<Set<number>>(new Set());
  const [seededInitial, setSeededInitial] = useState(false);
  // Set once loading has genuinely settled AND at least one requested id
  // never made it into `eligible` -- lets the UI say WHY a manuscript the
  // instructor explicitly asked to re-run isn't in the list, instead of
  // silently showing an empty or unrelated selection.
  const [excludedInitialCount, setExcludedInitialCount] = useState(0);
  const [rowState, setRowState] = useState<Record<number, RowState>>({});
  const [submittedManuscripts, setSubmittedManuscripts] = useState<ManuscriptListItem[]>([]);
  const [submittedFormat, setSubmittedFormat] = useState<RubricListItem>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const selected = useMemo(() => hasSubmitted ? selectedIds :
    new Set([...selectedIds].filter((id) => eligible.some((m) => m.id === id))),
    [selectedIds, eligible, hasSubmitted]);
  const requestedDeleted = (manuscripts ?? []).some((m) => m.purged_at && initialManuscriptIds?.includes(m.id));
  const [announcement, setAnnouncement] = useState("");
  const [submissionAttempt, setSubmissionAttempt] = useState(0);
  const outcomesHeadingRef = useRef<HTMLHeadingElement>(null);
  const createCheckRun = useCreateCheckRun();
  const dataReady = !manuscriptsPending && !manuscriptsError && !familiesPending && activeFamily !== undefined;

  useEffect(() => {
    if (submissionAttempt > 0) outcomesHeadingRef.current?.focus();
  }, [submissionAttempt]);

  function navigateFromOutcomesHeading(event: KeyboardEvent<HTMLHeadingElement>) {
    if (event.key !== "Tab") return;
    const dialog = event.currentTarget.closest('[role="dialog"]');
    const controls = dialog?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])');
    event.preventDefault();
    if (controls?.length) controls[event.shiftKey ? controls.length - 1 : 0].focus();
  }

  // Default: everything eligible is selected, since a version this
  // manuscript was graded against can never be the one just activated
  // (each version is its own row/id) -- every eligible manuscript is,
  // by construction, stale relative to what's active now. Seeded once
  // loading has genuinely settled, not just once `eligible` is non-empty
  // (a genuinely-empty eligible set, e.g. every requested id belonged to
  // another family, must still resolve instead of retrying forever), so
  // the instructor's own deselections survive a background refetch.
  useEffect(() => {
    if (seededInitial || !dataReady) return;
    if (initialManuscriptIds && initialManuscriptIds.length > 0) {
      const present = initialManuscriptIds.filter((id) => eligible.some((m) => m.id === id));
      setSelected(new Set(present));
      setExcludedInitialCount(initialManuscriptIds.length - present.length);
      setSeededInitial(true);
      return;
    }
    setSelected(new Set(eligible.map((m) => m.id)));
    setSeededInitial(true);
  }, [eligible, initialManuscriptIds, seededInitial, dataReady]);

  // Debounced so toggling several checkboxes quickly doesn't fire the
  // estimate endpoint once per click. `debouncedIds` is compared against
  // the LIVE selection by CONTENT (sorted key), not by length -- a
  // swap-pattern edit within the debounce window (deselect one, select a
  // different one, net count unchanged) previously left a length-only
  // check reporting "settled" while still describing the previous
  // selection (UX review finding, P2: a real quota estimate could be
  // shown as final for the wrong set of manuscripts for up to 400ms).
  const [debouncedIds, setDebouncedIds] = useState<number[]>([]);
  const selectedKey = [...selected].sort((a, b) => a - b).join(",");
  useEffect(() => {
    const handle = setTimeout(() => setDebouncedIds([...selected]), 400);
    return () => clearTimeout(handle);
    // BUG-086: `selectedKey` is deliberately the ONLY dependency --
    // it's a content fingerprint of `selected` built specifically so
    // this effect re-debounces on a real selection change, not on every
    // `Set` reference change; listing `selected` itself would defeat
    // that entirely. `selected` is still read correctly when the timeout
    // fires, since closures capture the render's live value. The OLD
    // `eslint-disable` comment here suppressed nothing (eslint isn't
    // installed; oxlint is, and DOES enforce this rule -- confirmed live).
    // This is oxlint's own real directive syntax, verified to suppress it.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);
  const debouncedKey = [...debouncedIds].sort((a, b) => a - b).join(",");

  // V-108: each manuscript re-runs the rubrics its last check applied, in the
  // same roles, moved to each family's active version.
  const rubricSets = useMemo(() => new Map((manuscripts ?? []).map((m) => [m.id,
    activeFamily ? rerunRubricSet(m, families ?? [], activeFamily) : null])), [manuscripts, families, activeFamily]);
  const debouncedSets = debouncedIds.map((id) => rubricSets.get(id) ?? null);
  const sharedSet: RerunRubricSet | null = debouncedSets.length > 0 && debouncedSets.every((set) => sameRubricSet(set, debouncedSets[0]))
    ? debouncedSets[0] : null;
  const mixedSets = debouncedSets.length > 1 && !debouncedSets.every((set) => sameRubricSet(set, debouncedSets[0]));
  const estimate = useRerunEstimate(debouncedIds, activeFamily?.id, sharedSet);
  const estimatePending = estimate.isPending || debouncedKey !== selectedKey;

  // Native `checked` can't express partial selection -- `indeterminate`
  // is DOM-only, set imperatively (UX review finding, P2: without this,
  // "some selected" and "none selected" rendered identically, both as a
  // plain unchecked box, on the one control meant to summarize either).
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!selectAllRef.current) return;
    selectAllRef.current.indeterminate = selected.size > 0 && selected.size < eligible.length;
  }, [selected, eligible.length]);

  function toggle(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((prev) => (prev.size === eligible.length ? new Set() : new Set(eligible.map((m) => m.id))));
  }

  async function submit(ids: number[]) {
    const targetFormat = submittedFormat ?? activeFamily;
    if (!targetFormat) return;
    if (!hasSubmitted) {
      setSubmittedManuscripts(eligible.filter((m) => selected.has(m.id)));
      setSubmittedFormat(targetFormat);
    }
    setIsSubmitting(true);
    setHasSubmitted(true);
    setSubmissionAttempt((attempt) => attempt + 1);
    setAnnouncement("");
    try {
      const outcomes = { ...rowState };
      for (const id of ids) {
        setRowState((prev) => ({ ...prev, [id]: { status: "submitting" } }));
        try {
          const set = rubricSets.get(id);
          const run = await createCheckRun.mutateAsync(set && set.rubricIds.length > 1
            ? { manuscript_id: id, rubric_ids: set.rubricIds, ...(Object.keys(set.roles).length ? { rubric_roles: set.roles } : {}) }
            : { manuscript_id: id, rubric_id: targetFormat.id });
          outcomes[id] = { status: "submitted", runId: run.id };
          setRowState((prev) => ({
            ...prev,
            [id]: outcomes[id],
          }));
        } catch (err) {
          const message = err instanceof ApiError ? err.message : "Could not confirm this request. Check manuscript progress before retrying.";
          outcomes[id] = { status: "failed", message };
          setRowState((prev) => ({ ...prev, [id]: { status: "failed", message } }));
        }
      }
      const accepted = Object.values(outcomes).filter((state) => state.status === "submitted").length;
      const unconfirmed = Object.values(outcomes).filter((state) => state.status === "failed").length;
      setAnnouncement(
        `Request submission finished. ${accepted} check ${accepted === 1 ? "request" : "requests"} accepted.${unconfirmed > 0 ? ` ${unconfirmed} ${unconfirmed === 1 ? "request" : "requests"} could not be confirmed.` : ""}`,
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  const selectedList = [...selected];
  const failedIds = Object.entries(rowState)
    .filter(([, s]) => s.status === "failed")
    .map(([id]) => Number(id))
    .filter((id) => !(manuscripts ?? []).some((m) => m.id === id && m.purged_at));
  const allDone = hasSubmitted && !isSubmitting;
  const allFailed = allDone && failedIds.length === selectedList.length && selectedList.length > 0;

  const submittedRows = hasSubmitted
    ? submittedManuscripts
    : eligible;
  const displayFormat = submittedFormat ?? activeFamily;

  let footer: React.ReactNode;
  if (!hasSubmitted) {
    footer = (
      <>
        <button
          type="button"
          onClick={onClose}
          className="signal-button signal-button--secondary"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => submit(selectedList)}
          disabled={selectedList.length === 0 || !activeFamily}
          className="signal-button signal-button--primary"
        >
          Run {selectedList.length} {selectedList.length === 1 ? "manuscript" : "manuscripts"} again
        </button>
      </>
    );
  } else if (isSubmitting) {
    footer = (
      <button
        type="button"
        disabled
        aria-busy="true"
        className="signal-button signal-button--primary"
      >
        Submitting.
      </button>
    );
  } else if (allFailed) {
    footer = (
      <>
        <button type="button" onClick={onClose} className="signal-button signal-button--secondary">
          Close
        </button>
        <button type="button" onClick={() => submit(selectedList)} className="signal-button signal-button--primary">
          Retry {failedIds.length} unconfirmed {failedIds.length === 1 ? "request" : "requests"}
        </button>
      </>
    );
  } else if (failedIds.length > 0) {
    footer = (
      <>
        <button type="button" onClick={onClose} className="signal-button signal-button--secondary">
          Close
        </button>
        <button type="button" onClick={() => submit(failedIds)} className="signal-button signal-button--primary">
          Retry {failedIds.length} unconfirmed {failedIds.length === 1 ? "request" : "requests"}
        </button>
      </>
    );
  } else {
    footer = (
      <button type="button" onClick={onClose} className="signal-button signal-button--primary">
        Done
      </button>
    );
  }

  return (
    <Dialog title={fromRubric ? RERUN_FROM_RUBRIC_COPY.action : "Run again"} onClose={isSubmitting ? undefined : onClose} size="lg" actions={footer}>
        <div className="signal-group-flow">
          {fromRubric && !hasSubmitted && <p className="signal-text-help">{RERUN_FROM_RUBRIC_COPY.explain}</p>}
          <p role="status" aria-atomic="true" className="signal-visually-hidden">
            {announcement}
          </p>
          {hasSubmitted && <h3 ref={outcomesHeadingRef} tabIndex={-1} onKeyDown={navigateFromOutcomesHeading} className="signal-text-strong">Check request outcomes</h3>}

          <div className="signal-group-flow" aria-busy={isSubmitting}>
          {!hasSubmitted && requestedDeleted && <p role="status">This manuscript cannot be checked again because its stored file was deleted. Upload it again from Manuscripts.</p>}
          {!hasSubmitted && (manuscriptsPending || familiesPending) ? (
            <div role="status" aria-live="polite" aria-busy="true" className="signal-text-help signal-inline-row">
              <SpinnerIcon />
              Loading manuscripts.
            </div>
          ) : !hasSubmitted && manuscriptsError ? (
            <div role="alert" className="signal-note signal-note--warning">
              Could not load your manuscripts.{" "}
              <button type="button" onClick={() => refetch()} className="signal-link-button">
                Try again
              </button>
              .
            </div>
          ) : !displayFormat ? (
            <p className="signal-note">
              No rubric is active right now. Activate a rubric version before running
              manuscripts again.
            </p>
          ) : !hasSubmitted && eligible.length === 0 ? (
            <p className="signal-note">
              {(manuscripts ?? []).some((m) => m.purged_at)
                ? "No manuscripts with retained source files are available to run again for this rubric."
                : (manuscripts ?? []).some((m) => m.latest_done_check_run_id !== null)
                ? `No manuscripts have been checked against ${displayFormat.title} yet, so there's nothing to run again.`
                : "No manuscripts have been checked yet, so there's nothing to run again."}
            </p>
          ) : (
            <>
              <p className="signal-note signal-note--info">
                Runs against <b>{displayFormat.title}</b> v{displayFormat.version}, {displayFormat.criteria_count}{" "}
                criteria.
              </p>

              {hasSubmitted && failedIds.length > 0 && <p className="signal-text-help">Check manuscript progress before retrying an unconfirmed request. The earlier request may already have been accepted.</p>}

              {/* V-071 (first-time-user review finding, live-reproduced): this paragraph
                  used to unconditionally claim "all manuscripts... selected
                  by default" even when opened from a single row's Re-run
                  button, where only that one manuscript is preselected --
                  the checkboxes were right and the sentence describing them
                  was wrong. */}
              {!hasSubmitted &&
                (initialManuscriptIds && initialManuscriptIds.length > 0 ? (
                  // A count fixed at seeding time, not a live read of
                  // `selected` -- the sentence describes what was selected
                  // BY DEFAULT, and must not silently start describing
                  // whatever the instructor has toggled since. If nothing
                  // requested actually made it in (every id excluded), the
                  // paragraph below this one already explains that; saying
                  // "selected by default" here too would contradict it.
                  initialManuscriptIds.length - excludedInitialCount > 0 && (
                    <p className="signal-text-help">
                      Only the manuscript{initialManuscriptIds.length - excludedInitialCount === 1
                        ? ""
                        : "s"}{" "}
                      you chose{" "}
                      {initialManuscriptIds.length - excludedInitialCount === 1 ? "is" : "are"}{" "}
                      selected by default. Select others below if you want to run them again too.
                    </p>
                  )
                ) : (
                  <p className="signal-text-help">
                    All manuscripts previously checked against {displayFormat.title} are selected by
                    default. Deselect any you don't want to run again.
                  </p>
                ))}

              {!hasSubmitted && excludedInitialCount > 0 && (
                <p className="signal-note signal-note--warning">
                  The manuscript{excludedInitialCount === 1 ? "" : "s"} you selected{" "}
                  {excludedInitialCount === 1 ? "isn't" : "aren't"} included below: either{" "}
                  {excludedInitialCount === 1 ? "it wasn't" : "they weren't"} checked against{" "}
                  {displayFormat.title}, or {excludedInitialCount === 1 ? "its" : "their"} program no
                  longer matches this rubric's.
                </p>
              )}

              <div className="signal-stack">
                {!hasSubmitted && (
                  <label className="signal-text-label signal-inline-row">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={selected.size === eligible.length}
                      onChange={toggleAll}
                    />
                    Select all
                  </label>
                )}
                {submittedRows.map((m) => {
                  const identity = manuscriptIdentity(m.group_label, m.original_filename);
                  const { label, tone } = manuscriptStatus(m);
                  const state = rowState[m.id];

                  const identityBlock = (
                    <span className="signal-min-0 signal-grow">
                      <span className="signal-text-label signal-truncate" title={identity.primary}>
                        {identity.primary}
                      </span>
                      {identity.secondary && (
                        <span className="signal-text-help signal-truncate" title={identity.secondary}>
                          {identity.secondary}
                        </span>
                      )}
                      <span className="signal-text-help signal-inline-row signal-gap-before">
                        {!hasSubmitted && (
                          <>
                            <StatusChip tone={tone}>{label}</StatusChip>
                            <span>Last checked {formatDate(m.created_at)}</span>
                          </>
                        )}
                        {hasSubmitted && state?.status === "submitted" && (
                          <>
                            <span>
                              Check request accepted.
                            </span>
                            <a href={`/checks/${state.runId}`} className="signal-link-button">
                              View progress
                            </a>
                          </>
                        )}
                        {hasSubmitted && state?.status === "failed" && <span className="signal-text-error">{state.message}</span>}
                      </span>
                      {!hasSubmitted && <RubricSetLine set={rubricSets.get(m.id) ?? null} families={families ?? []} />}
                    </span>
                  );

                  if (hasSubmitted) {
                    // No form control once submitted (the checkbox is
                    // replaced by a static status indicator) -- a plain
                    // row, not a <label>, since there's nothing left to
                    // associate a label WITH.
                    return (
                      <div key={m.id} className="signal-text-body signal-inline-row signal-inline-row--start">
                        <span className="signal-no-shrink signal-gap-before">
                          {!state || state.status === "waiting" ? (
                            <span className="signal-text-help">Waiting to submit.</span>
                          ) : state.status === "submitting" ? (
                            <span className="signal-text-info signal-inline-row">
                              <SpinnerIcon /> Submitting.
                            </span>
                          ) : state.status === "submitted" ? (
                            <span className="signal-text-success">Submitted</span>
                          ) : (
                            <span className="signal-text-error">Not confirmed</span>
                          )}
                        </span>
                        {identityBlock}
                      </div>
                    );
                  }

                  // The row's only interactive control is the checkbox,
                  // so wrapping the whole row in <label> gives it a real
                  // accessible name (the manuscript's own identity text)
                  // instead of an anonymous checkbox, and doubles as a
                  // larger touch target (WCAG 2.5.8 / mobile thumb-target
                  // guidance) -- found missing in this session's own
                  // test-writing (a row checkbox had no accessible name
                  // at all until this fix).
                  return (
                    <label key={m.id} className="signal-text-body signal-inline-row signal-inline-row--start">
                      <input
                        type="checkbox"
                        checked={selected.has(m.id)}
                        onChange={() => toggle(m.id)}
                        // UX review finding, P3: without this, the
                        // wrapping <label>'s full text (identity + status
                        // pill + date) became the accessible name --
                        // correct information, but a much longer
                        // announcement per row than a sighted user scans
                        // in under a second across ~20 rows. Overrides
                        // to just the identity, per WAI-ARIA's own
                        // accname precedence (aria-label wins over label
                        // content).
                        aria-label={identity.primary}
                        className="signal-gap-before"
                      />
                      {identityBlock}
                    </label>
                  );
                })}
              </div>

              {!hasSubmitted && selected.size > 0 && (
                <div
                  role={estimate.isError ? "alert" : "status"}
                  aria-live="polite"
                  aria-busy={estimatePending}
                  className={
                    estimate.isError
                      ? "signal-note signal-note--warning"
                      : "signal-note signal-note--info"
                  }
                >
                  {estimate.isError ? (
                    <>
                      Could not estimate AI usage right now.{" "}
                      <button type="button" onClick={() => estimate.refetch()} className="signal-link-button">
                        Try again
                      </button>
                      .
                    </>
                  ) : estimatePending ? (
                    <span className="signal-inline-row">
                      <SpinnerIcon /> Estimating AI usage.
                    </span>
                  ) : estimate.data && mixedSets ? (
                    <>
                      Estimated AI usage for the first rubric only: <b>{estimate.data.total_estimated_calls}</b>{" "}
                      {estimate.data.total_estimated_calls === 1 ? "call" : "calls"}. The selected manuscripts were checked
                      against different sets of rubrics, so the other rubrics are not in this number.
                    </>
                  ) : estimate.data && sharedSet && sharedSet.rubricIds.length > 1 && estimate.data.predicted_calls_worst_case !== undefined ? (
                    <>
                      Estimated AI usage for {sharedSet.rubricIds.length} rubrics: about <b>{estimate.data.predicted_calls_typical ?? estimate.data.total_estimated_calls}</b>{" "}
                      {(estimate.data.predicted_calls_typical ?? estimate.data.total_estimated_calls) === 1 ? "call" : "calls"}, up to{" "}
                      {estimate.data.predicted_calls_worst_case}, across {selected.size} {selected.size === 1 ? "manuscript" : "manuscripts"}.
                      {estimate.data.fits_remaining_quota === false && <> This could need more than the {estimate.data.calls_remaining} AI requests left today.</>}
                    </>
                  ) : estimate.data && estimate.data.manuscripts_with_no_estimate === 0 ? (
                    <>
                      Estimated AI usage: <b>{estimate.data.total_estimated_calls}</b>{" "}
                      {estimate.data.total_estimated_calls === 1 ? "call" : "calls"} across{" "}
                      {selected.size} {selected.size === 1 ? "manuscript" : "manuscripts"}.
                    </>
                  ) : estimate.data && estimate.data.total_estimated_calls > 0 ? (
                    <>
                      Estimated AI usage: <b>{estimate.data.total_estimated_calls}</b>{" "}
                      {estimate.data.total_estimated_calls === 1 ? "call" : "calls"} across{" "}
                      {selected.size - estimate.data.manuscripts_with_no_estimate} of {selected.size}{" "}
                      selected manuscripts. {estimate.data.manuscripts_with_no_estimate}{" "}
                      {estimate.data.manuscripts_with_no_estimate === 1 ? "has" : "have"} no estimate
                      available (never checked against this rubric before, or its last check made no
                      AI calls), and {estimate.data.manuscripts_with_no_estimate === 1 ? "is" : "are"}{" "}
                      not included in this total.
                    </>
                  ) : (
                    <>
                      No AI usage estimate is available for the {selected.size} selected{" "}
                      {selected.size === 1 ? "manuscript" : "manuscripts"} (they were never checked
                      against this rubric before, or their last check made no AI calls). You can
                      still proceed.
                    </>
                  )}
                </div>
              )}
            </>
          )}
          </div>
        </div>
      </Dialog>
  );
}

const ROLE_WORDS = { counts: "counts toward readiness", reported_only: "reported only" } as const;

// The rubrics a re-run applies, said in the row when there is more than the
// primary one, or when one could not be carried over.
function RubricSetLine({ set, families }: { set: RerunRubricSet | null; families: readonly RubricListItem[] }) {
  if (!set || (set.rubricIds.length <= 1 && set.leftOut === 0)) return null;
  const names = set.rubricIds.map((id) => {
    const title = families.find((family) => family.id === id)?.title ?? `Rubric ${id}`;
    const role = set.roles[id];
    return role ? `${title} (${ROLE_WORDS[role]})` : title;
  });
  return (
    <span className="signal-text-help">
      Rubrics: {names.join(", ")}.
      {set.leftOut > 0 && ` ${set.leftOut} ${set.leftOut === 1 ? "rubric" : "rubrics"} from the last check ${set.leftOut === 1 ? "has" : "have"} no active version and ${set.leftOut === 1 ? "is" : "are"} left out.`}
    </span>
  );
}
