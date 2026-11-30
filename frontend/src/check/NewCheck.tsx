// Screen 4e — Start a check (F3.1-F3.6, V-108). Picks WHICH already-ingested
// manuscript to check against WHICH active rubrics: one or more, each with
// its role (counts toward readiness, or reported only) and its place in the
// report, and shows the AI request estimate before anything is spent.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { reviewDeskDestination } from "../routing/reviewDeskReturn";
import { ApiError } from "../api/client";
import type { Rubric, RubricKind, RubricListItem, RubricRole } from "../api/types";
import { Alert } from "../ui/Alert";
import { Dialog } from "../ui/Dialog";
import { Disclosure } from "../ui/Disclosure";
import { IconChip, PassMarkTrack, SegmentToggle, SetupIcon, SplitBar } from "../ui/SetupVisuals";
import { KindChip, NO_LEVELS_CHIP } from "../rubric/RubricVisuals";
import { criteriaSplitParts } from "../rubric/rubricScale";
import { formatManuscriptOption, manuscriptIdentity } from "../domain/manuscriptLabel";
import { isRubricEligibleForProgram } from "../domain/rubricEligibility";
import { useRubricDetails, useRubricFamilies } from "../rubric/useRubric";
import { formatChoiceContext } from "../domain/formatIdentity";
import { useCreateCheckRun, useManuscripts, useSelectionEstimate } from "./useCheckRun";
import { formatDateTime } from "../domain/localDate";
import { useQuota } from "../api/useQuota";
import { SelectionEstimate } from "./SelectionEstimate";
import {
  effectiveRoles, estimateBlocksStart, estimateState, moveRubric, noRubricCounts, requestsWord, toggleRubric,
} from "./rubricSelection";
import { isRubricDetail, passMarkLabel } from "../rubric/rubricFacts";
import { hasLevelledPaperCriterion } from "../rubric/levelRules";
import { NO_LEVELS_WARNING } from "../rubric/rubricCopy";
import { SignalIcon } from "../ui/icons";

function SpinnerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="signal-spin">
      <path d="M20 12a8 8 0 1 0-2.5 5.8" />
      <path d="M20 8v4h-4" />
    </svg>
  );
}

// BUG-298: where a rubric is uploaded and activated (the "Rubrics"
// destination in config/signalRoutes.ts).
const REQUIRED_FORMAT_PATH = "/rubric";

interface Problem {
  id: string;
  message: string;
  // BUG-040: absent for a structural blocker with nowhere in this dialog to
  // jump to, so it renders as text rather than a button that does nothing.
  action?: () => void;
}

const ROLE_LABEL: Record<RubricRole, string> = {
  counts: "Counts toward readiness",
  reported_only: "Reported only",
};

// The words drawn on the two segments; the full role is the radio's name.
const ROLE_SHORT: Record<RubricRole, string> = {
  counts: "Counts",
  reported_only: "Reported only",
};

export function NewCheckModal({
  onClose,
  initialManuscriptId,
  onUploadManuscript,
}: {
  onClose: () => void;
  /** Preselects a just-uploaded manuscript (V-059's Dashboard handoff) --
   * only applied once it's actually present in the loaded picker list. */
  initialManuscriptId?: number;
  /** When supplied, the "no manuscripts" blocker becomes a real action. */
  onUploadManuscript?: () => void;
}) {
  const {
    data: manuscripts,
    isPending: manuscriptsPending,
    isError: manuscriptsError,
    refetch: refetchManuscripts,
  } = useManuscripts();
  const {
    data: families,
    isPending: familiesPending,
    isError: familiesError,
    refetch: refetchFamilies,
  } = useRubricFamilies();
  const quota = useQuota();
  const create = useCreateCheckRun();
  const navigate = useNavigate();
  const location = useLocation();

  const readyManuscripts = useMemo(
    () => (manuscripts ?? []).filter((m) => m.ingest_status === "done" && !m.purged_at),
    [manuscripts],
  );
  const pendingManuscripts = useMemo(
    () => (manuscripts ?? []).filter((m) => m.ingest_status === "pending" || m.ingest_status === "processing"),
    [manuscripts],
  );
  const activeFamilies = useMemo(
    () => (families ?? []).filter((f) => f.is_active).sort((a, b) => a.title.localeCompare(b.title)),
    [families],
  );

  const [manuscriptId, setManuscriptId] = useState<number | "">("");
  // Undefined until the instructor touches the list; until then the default
  // selection below applies, so a late-arriving list can still seed it.
  const [chosenRubricIds, setChosenRubricIds] = useState<number[]>();
  const [roleOverrides, setRoleOverrides] = useState<Record<number, RubricRole>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [focusSummaryToken, setFocusSummaryToken] = useState(0);

  const manuscriptSelectRef = useRef<HTMLSelectElement>(null);
  const firstRubricRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusSummaryToken === 0) return;
    summaryRef.current?.focus();
  }, [focusSummaryToken]);

  // V-059: preselects a just-uploaded manuscript once it appears in the
  // loaded, ready list. An explicit pick always wins.
  useEffect(() => {
    if (initialManuscriptId === undefined) return;
    if (manuscriptId !== "") return;
    if (readyManuscripts.some((m) => m.id === initialManuscriptId)) {
      setManuscriptId(initialManuscriptId);
    }
  }, [initialManuscriptId, readyManuscripts, manuscriptId]);

  // BUG-039: a "no active rubric"/"no manuscripts" block is a fact about the
  // account, so it is shown and focused as soon as the lists have loaded.
  useEffect(() => {
    if (manuscriptsPending || familiesPending || manuscriptsError || familiesError) return;
    const structural = computeProblems().some(
      (p) => p.id === "no-manuscripts" || p.id === "no-rubric",
    );
    if (!structural) return;
    setFocusSummaryToken((t) => t + 1);
    // BUG-086: fires only on the loading-state transition; `computeProblems`
    // is read as a one-shot snapshot at that moment.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [manuscriptsPending, familiesPending, manuscriptsError, familiesError]);

  const selectedManuscript = readyManuscripts.find((m) => m.id === manuscriptId);
  const requestedDeleted = (manuscripts ?? []).some((m) =>
    m.id === (manuscriptId === "" ? initialManuscriptId : manuscriptId) && Boolean(m.purged_at));

  // V-064: once a manuscript is chosen, only rubrics eligible for its program
  // are offered; the others are counted and explained below.
  const eligibleFamilies = selectedManuscript
    ? activeFamilies.filter((f) => isRubricEligibleForProgram(selectedManuscript.program, f.program))
    : activeFamilies;
  const noEligibleRubricForProgram =
    selectedManuscript?.program != null && activeFamilies.length > 0 && eligibleFamilies.length === 0;
  const excludedForProgramCount = selectedManuscript ? activeFamilies.length - eligibleFamilies.length : 0;

  const detailQueries = useRubricDetails(eligibleFamilies.map((f) => f.id));
  const details = new Map<number, Rubric>();
  eligibleFamilies.forEach((family, index) => {
    const data = detailQueries[index]?.data;
    if (isRubricDetail(data)) details.set(family.id, data);
  });
  const kinds: Record<number, RubricKind | undefined> = Object.fromEntries(
    eligibleFamilies.map((f) => [f.id, details.get(f.id)?.kind]));

  // Default: the only eligible rubric, or the one rubric tied to this
  // manuscript's program. An explicit choice wins and is cut back to the
  // rubrics still eligible.
  const defaultSelection = eligibleFamilies.length === 1
    ? [eligibleFamilies[0].id]
    : (() => {
      const tied = selectedManuscript?.program
        ? eligibleFamilies.filter((f) => f.program === selectedManuscript.program) : [];
      return tied.length === 1 ? [tied[0].id] : [];
    })();
  const selected = (chosenRubricIds ?? defaultSelection).filter((id) => eligibleFamilies.some((f) => f.id === id));

  const testMode = quota.data?.mode === "fake";
  // A selection where nothing would count is refused here, so it is never
  // sent to be priced.
  const rolesByKind = effectiveRoles({ selected, overrides: roleOverrides, estimate: undefined, kinds });
  const estimate = useSelectionEstimate({
    manuscriptId: selectedManuscript?.id,
    rubricIds: selected,
    roleOverrides,
    enabled: !testMode && !requestedDeleted && !(selected.length > 1 && noRubricCounts(selected, rolesByKind)),
  });
  const roles = effectiveRoles({ selected, overrides: roleOverrides, estimate: estimate.data, kinds });
  const noneCounts = selected.length > 1 && noRubricCounts(selected, roles);
  const estimateView = estimateState({
    enabled: selectedManuscript !== undefined && selected.length > 0 && !noneCounts,
    testMode,
    isPending: estimate.isPending,
    error: estimate.error,
    data: estimate.data,
  });
  const blockedReason = noneCounts ? "At least one rubric must count toward readiness." : estimateBlocksStart(estimateView);
  const familyById = new Map(eligibleFamilies.map((f) => [f.id, f]));

  function setSelection(next: number[]) {
    setChosenRubricIds(next);
  }

  function computeProblems(): Problem[] {
    const problems: Problem[] = [];
    if (requestedDeleted) {
      problems.push({ id: "deleted-manuscript", message: "This manuscript's stored file was deleted. Upload it again to start a new check.", action: onUploadManuscript });
    } else if (readyManuscripts.length === 0) {
      problems.push({ id: "no-manuscripts", message: "No manuscripts are available to check yet.", action: onUploadManuscript });
    } else if (manuscriptId === "" || !selectedManuscript) {
      problems.push({ id: "manuscript", message: "Choose a manuscript.", action: () => manuscriptSelectRef.current?.focus() });
    }
    if (activeFamilies.length === 0) {
      // BUG-298: the missing rubric is the first step, so it gets a direct
      // way forward to the Rubrics screen.
      problems.push({
        id: "no-rubric",
        message: "No rubric is active yet.",
        action: () => {
          onClose();
          navigate(REQUIRED_FORMAT_PATH);
        },
      });
    } else if (noEligibleRubricForProgram) {
      problems.push({
        id: "no-eligible-rubric",
        message: `No active rubric is set up for this manuscript's program (${selectedManuscript!.program}). Set a rubric's program on the Rubrics screen, or clear this manuscript's program.`,
      });
    } else if (selected.length === 0) {
      problems.push({ id: "rubric", message: "Select at least one rubric.", action: () => firstRubricRef.current?.focus() });
    }
    return problems;
  }

  function handleStart() {
    setSubmitAttempted(true);
    const problems = computeProblems();
    if (problems.length > 0) {
      setFocusSummaryToken((t) => t + 1);
      return;
    }
    if (blockedReason) return;
    create.mutate(
      {
        manuscript_id: manuscriptId as number,
        rubric_ids: selected,
        // Every role is sent as shown, so the check is exactly what was on screen.
        rubric_roles: Object.fromEntries(selected.map((id) => [id, roles[id]])),
      },
      { onSuccess: (run) => navigate(reviewDeskDestination(`/checks/${run.id}`, location)) },
    );
  }

  // BUG-039: structural blockers show as soon as they are known; choice
  // blockers wait for a Start attempt.
  const currentProblems = computeProblems().filter((p) => {
    if (submitAttempted) return true;
    if (p.id === "no-manuscripts") return !manuscriptsPending && !manuscriptsError;
    if (p.id === "deleted-manuscript") return !manuscriptsPending && !manuscriptsError;
    if (p.id === "no-rubric") return !familiesPending && !familiesError;
    if (p.id === "no-eligible-rubric") return !familiesPending && !familiesError;
    return false;
  });
  const manuscriptInvalid = currentProblems.some((p) => p.id === "manuscript");
  const rubricInvalid = currentProblems.some((p) => p.id === "rubric");
  const serverError =
    create.error instanceof ApiError
      ? create.error.message
      : create.error
        ? "Could not start the check. Please try again."
        : null;
  const groups: { kind: RubricKind; label: string; items: RubricListItem[] }[] = [
    { kind: "general" as const, label: "General rubrics", items: eligibleFamilies.filter((f) => kinds[f.id] !== "student_outcome") },
    { kind: "student_outcome" as const, label: "Student outcome rubrics", items: eligibleFamilies.filter((f) => kinds[f.id] === "student_outcome") },
  ].filter((group) => group.items.length > 0);
  const estimateRubrics = new Map((estimate.data?.rubrics ?? []).map((item) => [item.rubric_id, item]));
  let firstRendered = false;

  return (
    <Dialog
      title="Start a check"
      size="lg"
      onClose={create.isPending ? undefined : onClose}
      footerNote={blockedReason && selected.length > 0 && selectedManuscript ? <span id="start-check-blocked">{blockedReason}</span> : undefined}
      actions={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={create.isPending}
            className="signal-button signal-button--secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleStart}
            disabled={create.isPending || requestedDeleted || Boolean(blockedReason && selectedManuscript && selected.length > 0)}
            aria-busy={create.isPending ? "true" : undefined}
            aria-describedby={blockedReason && selected.length > 0 && selectedManuscript ? "start-check-blocked" : undefined}
            className="signal-button signal-button--brand"
          >
            {create.isPending ? "Starting check." : "Start check"}
          </button>
        </>
      }
    >
      <div className="signal-group-flow">
        {currentProblems.length > 0 && (
          <div ref={summaryRef} tabIndex={-1} role="alert" className="signal-note signal-note--warning">
            <p className="signal-text-strong">Fix the following before starting this check:</p>
            <ul className="signal-bullets signal-gap-before">
              {currentProblems.map((p) => (
                <li key={p.id}>
                  {p.action ? (
                    <button type="button" onClick={p.action} className="signal-link-button">{p.message}</button>
                  ) : (
                    p.message
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* A plain div, not a <label> around the field: the retry button in
            the error state would otherwise take the label text into its name. */}
        <div className="signal-attached-flow">
          <span id="manuscript-label" className="signal-text-label">Manuscript</span>
          {manuscriptsPending ? (
            <div role="status" aria-live="polite" aria-busy="true" className="signal-note signal-inline-row">
              <SpinnerIcon />
              Loading manuscripts.
            </div>
          ) : manuscriptsError ? (
            <div role="alert" className="signal-note signal-note--warning">
              Could not load your manuscripts.{" "}
              <button type="button" onClick={() => refetchManuscripts()} className="signal-link-button">Try again</button>
              .
            </div>
          ) : readyManuscripts.length === 0 ? (
            <p className="signal-note">
              {manuscripts && manuscripts.length === 0
                ? "No manuscripts have been ingested yet. Once one finishes processing, it will appear here."
                : pendingManuscripts.length > 0
                  ? "Your manuscripts are still being processed. This can take a few minutes. Check back shortly."
                  : "None of your ingested manuscripts finished successfully. Close this and check the dashboard for why each one failed."}
            </p>
          ) : (
            <>
              <select
                ref={manuscriptSelectRef}
                aria-labelledby="manuscript-label"
                value={manuscriptId}
                onChange={(event) => setManuscriptId(event.target.value === "" ? "" : Number(event.target.value))}
                aria-invalid={manuscriptInvalid ? "true" : undefined}
                aria-describedby={manuscriptInvalid ? "manuscript-err" : undefined}
                className="signal-input"
              >
                <option value="">Select a manuscript.</option>
                {readyManuscripts.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatManuscriptOption(manuscriptIdentity(m.group_label, m.original_filename), formatDateTime(m.created_at))} · Upload {m.id}
                  </option>
                ))}
              </select>
              {manuscriptInvalid && <p id="manuscript-err" className="signal-text-warning">Choose a manuscript.</p>}
              {selectedManuscript && (() => {
                const identity = manuscriptIdentity(selectedManuscript.group_label, selectedManuscript.original_filename);
                return (
                  <p className="signal-text-help signal-wrap">
                    Selected: <b className="signal-text-label">{identity.primary}</b>
                    {identity.secondary && <> ({identity.secondary})</>}, uploaded{" "}
                    {formatDateTime(selectedManuscript.created_at)}. Upload {selectedManuscript.id}.
                  </p>
                );
              })()}
              {/* V-064 AC3: an unset program never narrows the choice. */}
              {selectedManuscript && selectedManuscript.program == null && (
                <p className="signal-text-help">This manuscript's program is not set, so every active rubric is offered.</p>
              )}
            </>
          )}
        </div>

        {(familiesPending || familiesError || eligibleFamilies.length > 0) && (
          <fieldset className="signal-rubric-picker" aria-describedby={rubricInvalid ? "rubric-hint rubric-err" : "rubric-hint"}>
            <legend className="signal-text-label">Rubrics to apply</legend>
            <p id="rubric-hint" className="signal-text-help">
              Select at least one; the four integrity checks run once for the manuscript.
            </p>
            {familiesPending ? (
              <div role="status" aria-live="polite" aria-busy="true" className="signal-note signal-inline-row">
                <SpinnerIcon />
                Loading rubrics.
              </div>
            ) : familiesError ? (
              <div role="alert" className="signal-note signal-note--warning">
                Could not load your rubrics.{" "}
                <button type="button" onClick={() => refetchFamilies()} className="signal-link-button">Try again</button>
                .
              </div>
            ) : (
              <>
                {groups.map((group) => (
                  <div key={group.kind} className="signal-rubric-picker__group">
                    {groups.length > 1 && <p className="signal-rubric-picker__group-title">{group.label}</p>}
                    <ul className="signal-rubric-picker__list signal-vis-choice-list">
                      {group.items.map((f) => {
                        const detail = details.get(f.id);
                        const index = eligibleFamilies.indexOf(f);
                        const failed = detailQueries[index]?.isError || (detailQueries[index]?.isSuccess && !detail);
                        const priced = estimateRubrics.get(f.id);
                        const isFirst = !firstRendered;
                        firstRendered = true;
                        const checked = selected.includes(f.id);
                        return (
                          <li key={f.id} className="signal-rubric-picker__row signal-vis-choice" data-checked={checked ? "true" : undefined}>
                            <label className="signal-rubric-picker__choice">
                              <input
                                ref={isFirst ? firstRubricRef : undefined}
                                type="checkbox"
                                checked={checked}
                                aria-invalid={rubricInvalid ? "true" : undefined}
                                onChange={() => setSelection(toggleRubric(selected, f.id))}
                              />
                              <span className="signal-rubric-picker__text">
                                <strong>{f.title} <span>Version {f.version}</span></strong>
                                <span className="signal-format-choice-context">{formatChoiceContext(f, eligibleFamilies)}</span>
                                {detail && (
                                  <span className="signal-vis-choice__facts">
                                    <span className="signal-vis-chips">
                                      <KindChip kind={detail.kind} />
                                      {!hasLevelledPaperCriterion(detail.criteria) && (
                                        <IconChip icon="warning" tone="warning" label="No levels yet, so this rubric shows no points or pass mark">{NO_LEVELS_CHIP}</IconChip>
                                      )}
                                    </span>
                                    {detail.effective_pass_mark !== undefined
                                      ? <PassMarkTrack size="sm" passMark={detail.effective_pass_mark} text={passMarkLabel(detail)} />
                                      : <span>{passMarkLabel(detail)}</span>}
                                    <SplitBar parts={criteriaSplitParts(detail.criteria)} label="Criteria by scope" />
                                  </span>
                                )}
                                {failed && <span className="signal-text-help">Kind and pass mark could not be loaded.</span>}
                                {checked && priced && (
                                  <span className="signal-text-help">
                                    {priced.predicted_grading_calls === 0
                                      ? "No AI requests for grading."
                                      : `About ${priced.predicted_grading_calls} ${requestsWord(priced.predicted_grading_calls)} to grade, up to ${priced.predicted_grading_calls_worst_case}.`}
                                  </span>
                                )}
                              </span>
                            </label>
                            <Link to={`/rubric/${f.id}/review`} target="_blank" rel="noopener noreferrer" className="signal-text-link"
                              aria-label={`View criteria of ${f.title}, version ${f.version}${eligibleFamilies.some((other) => other.id !== f.id && other.title === f.title && other.version === f.version) ? `, rubric #${f.id}` : ""} (opens in a new tab)`}>View criteria</Link>
                            {/* Outside the label, so opening it never ticks the box. */}
                            {checked && detail && !hasLevelledPaperCriterion(detail.criteria) && (
                              <Disclosure summary="What no levels means" summaryLabel={`What no levels means for ${f.title}`} className="signal-vis-choice__more">
                                <p className="signal-rubric-picker__warning"><SignalIcon name="warning" size={16} />{NO_LEVELS_WARNING}</p>
                              </Disclosure>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
                {rubricInvalid && <p id="rubric-err" className="signal-text-warning">Select at least one rubric.</p>}
              </>
            )}
          </fieldset>
        )}

        {/* V-064 AC4: a rubric left out for its program is counted, never silently hidden. */}
        {excludedForProgramCount > 0 && eligibleFamilies.length > 0 && (
          <p className="signal-text-help">
            {excludedForProgramCount} other active rubric{excludedForProgramCount === 1 ? "" : "s"} not
            shown: {excludedForProgramCount === 1 ? "its" : "their"} program doesn't match this
            manuscript's ({selectedManuscript!.program}).
          </p>
        )}

        {selected.length > 1 && (
          <section className="signal-rubric-order" aria-labelledby="rubric-order-heading">
            <h3 id="rubric-order-heading" className="signal-text-label">Report order and roles</h3>
            <p className="signal-text-help">The first rubric is the primary one; at least one must count.</p>
            <Disclosure summary="How order and roles work">
              <p className="signal-text-help">
                The first rubric is the primary one and its section comes first. A rubric that counts toward readiness is part
                of the readiness band. A reported only rubric gets its own section and points but does not move the band. At
                least one rubric must count.
              </p>
            </Disclosure>
            <ol className="signal-rubric-order__list">
              {selected.map((id, position) => {
                const family = familyById.get(id);
                if (!family) return null;
                return (
                  <li key={id} className="signal-rubric-order__row">
                    <div className="signal-rubric-order__identity">
                      <span className="signal-rubric-order__position" aria-hidden="true">{position + 1}</span>
                      <span><strong>{family.title}</strong>{position === 0 && <span className="signal-text-help"> Primary rubric</span>}</span>
                    </div>
                    <div className="signal-control-cluster">
                      <button type="button" className="signal-button signal-button--quiet" disabled={position === 0}
                        aria-label={`Move ${family.title} up`} onClick={() => setSelection(moveRubric(selected, id, -1))}><SetupIcon name="arrow-up" />Move up</button>
                      <button type="button" className="signal-button signal-button--quiet" disabled={position === selected.length - 1}
                        aria-label={`Move ${family.title} down`} onClick={() => setSelection(moveRubric(selected, id, 1))}><SetupIcon name="arrow-down" />Move down</button>
                    </div>
                    <fieldset className="signal-rubric-order__roles">
                      <legend className="signal-visually-hidden">Role of {family.title}</legend>
                      <SegmentToggle name={`rubric-role-${id}`} value={roles[id]}
                        onChange={(role) => setRoleOverrides((current) => ({ ...current, [id]: role }))}
                        options={[
                          { value: "counts", label: ROLE_SHORT.counts, name: ROLE_LABEL.counts },
                          { value: "reported_only", label: ROLE_SHORT.reported_only, name: ROLE_LABEL.reported_only },
                        ]} />
                    </fieldset>
                  </li>
                );
              })}
            </ol>
            {noneCounts && (
              <p role="alert" className="signal-text-warning">
                At least one rubric must count toward readiness. Set one of them to Counts toward readiness.
              </p>
            )}
          </section>
        )}

        <SelectionEstimate
          state={estimateView}
          rubricCount={selected.length}
          resetAt={quota.data?.reset_at}
          selected={selected.map((id) => ({ id, title: familyById.get(id)?.title ?? `Rubric ${id}` }))}
          onRemove={(id) => setSelection(selected.filter((item) => item !== id))}
          onRetry={() => { void estimate.refetch(); }}
        />

        <p className="signal-text-help">Checks run one at a time; this one queues if another is running.</p>

        {serverError && (
          <Alert title="The check could not be started. Nothing was spent." tone="error" role="alert">{serverError}</Alert>
        )}
      </div>
    </Dialog>
  );
}
