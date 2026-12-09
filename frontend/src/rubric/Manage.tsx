// V-073 screen 4m — Rubrics. A list of every rubric with its kind and pass
// mark (V-108), the selected rubric as the workspace, and its versions as an
// explicit timeline that never looks like interchangeable rows.
import { useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ApiError } from "../api/client";
import type { RubricListItem } from "../api/types";
import type { Rubric, RubricKind } from "../api/types";
import { formatChoiceLabel } from "../domain/formatIdentity";
import { usePrograms } from "../dashboard/useDashboard";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { RerunModal } from "./RerunModal";
import { RERUN_FROM_RUBRIC_COPY } from "./rubricCopy";
import { FormatReviewStateTag } from "./RubricReviewParts";
import { UploadRubricModal } from "./UploadRubricModal";
import { CitationRecencySetting } from "./CitationRecencySetting";
import {
  useActivateRubric,
  useDeleteRubric,
  useRenameRubricFamily,
  useRubric,
  useRubricDetails,
  useRubricFamilies,
  useRubricVersions,
  useSetRubricFamilyProgram,
} from "./useRubric";
import { Disclosure } from "../ui/Disclosure";
import { Panel } from "../ui/Panel";
import { IconChip, SetupIcon } from "../ui/SetupVisuals";
import { StatusChip } from "../ui/StatusChip";
import { RubricIdentityForm } from "./RubricIdentityForm";
import { KIND_LABEL, criteriaCountText, isRubricDetail, kindLabel, passMarkLabel, passMarkShort } from "./rubricFacts";
import { KindChip, RubricSummaryTiles, VersionStateChip, type VersionStateWord } from "./RubricVisuals";
import { RUBRIC_TITLE_MAX_CHARS } from "../config/ui";
import { PageHeader } from "../ui/PageHeader";
import { formatDate } from "../domain/localDate";

interface DeleteTarget {
  id: number;
  version: number;
  title: string;
}

function ProgramControl({ familyId, program }: { familyId: string; program: string | null }) {
  const { data: programs, isPending } = usePrograms();
  const updateProgram = useSetRubricFamilyProgram();
  const [error, setError] = useState<string>();
  const fieldId = useId();
  if (isPending || !programs?.length) return null;
  const currentId = program ? programs.find((item) => item.name === program)?.id : undefined;

  async function onChange(value: string) {
    setError(undefined);
    try {
      await updateProgram.mutateAsync({
        familyId,
        programId: value ? Number(value) : null,
      });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not update the program. Try again.");
    }
  }

  return (
    <div className="signal-studio-field">
      <label htmlFor={fieldId}>Program</label>
      <select
        id={fieldId}
        value={currentId ?? ""}
        disabled={updateProgram.isPending}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Not set</option>
        {programs.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function VersionState({ version, latest }: { version: RubricListItem; latest: number }) {
  const label: VersionStateWord = version.is_active ? "Active" : version.version === latest ? "Draft" : "Superseded";
  return <VersionStateChip state={label} />;
}

type KindFilter = "all" | RubricKind;

// The master list: every rubric family with its kind, pass mark, version and
// program. Rows are links, so the selection lives in the address.
function RubricList({ families, selectedId, details }: {
  families: readonly RubricListItem[];
  selectedId: string;
  details: ReadonlyMap<number, Rubric>;
}) {
  const [filter, setFilter] = useState<KindFilter>("all");
  const kindOf = (family: RubricListItem): RubricKind => details.get(family.id)?.kind ?? "general";
  const counts = {
    all: families.length,
    general: families.filter((family) => kindOf(family) === "general").length,
    student_outcome: families.filter((family) => kindOf(family) === "student_outcome").length,
  };
  // Newest version first, so a rubric just uploaded is at the top.
  const shown = families.filter((family) => filter === "all" || kindOf(family) === filter)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    <Panel title="Your rubrics" headingLevel={2} headingId="rubric-list-heading" flush className="signal-rubric-list"
      count={<span className="signal-field-hint">Newest first</span>}>
      <div className="signal-segmented signal-rubric-list__filter" role="group" aria-label="Show rubrics of kind">
        {(["all", "general", "student_outcome"] as const).map((value) => (
          <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {value === "all" ? "All" : KIND_LABEL[value]} <span aria-hidden="true">{counts[value]}</span>
            <span className="signal-visually-hidden">, {counts[value]}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <div className="signal-rubric-list__empty">
          <p>No {filter === "student_outcome" ? "student outcome" : "general"} rubric yet.</p>
          <Button variant="quiet" onClick={() => setFilter("all")}>Show all rubrics</Button>
        </div>
      ) : (
        <ul className="signal-rubric-list__items">
          {shown.map((family) => {
            const detail = details.get(family.id);
            const current = family.rubric_family_id === selectedId;
            return (
              <li key={family.rubric_family_id} className={current ? "signal-rubric-list__item signal-vis-rubric-card signal-rubric-list__item--current" : "signal-rubric-list__item signal-vis-rubric-card"}>
                <Link to={`?family=${family.rubric_family_id}`} aria-current={current ? "true" : undefined}
                  aria-label={`${formatChoiceLabel(family, families)}${detail ? `, ${kindLabel(detail.kind)}, ${passMarkLabel(detail)}` : ""}`}>
                  <span className="signal-rubric-list__title">{family.title}</span>
                </Link>
                {/* One job per card: what it is, its state, and the one number that matters. The scale, split and tags are in the opened rubric. */}
                <span className="signal-vis-chips">
                  {detail && <KindChip kind={detail.kind} />}
                  <VersionStateChip state={family.is_active ? "Active" : "Draft"} />
                  {family.program && <StatusChip tone="neutral" title={`Program: ${family.program}`}>{family.program}</StatusChip>}
                </span>
                <span className="signal-vis-inline signal-vis-plain">
                  <span>{detail ? passMarkShort(detail) : "Pass mark loading"}</span>
                  <span>{criteriaCountText(family.criteria_count)}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// Every version of the rubric takes the new name; what it measured does not change.
function RenameDialog({ familyId, current, onClose, onRenamed }: {
  familyId: string;
  current: string;
  onClose: () => void;
  onRenamed: (title: string) => void;
}) {
  const rename = useRenameRubricFamily();
  const [title, setTitle] = useState(current);
  const [attempted, setAttempted] = useState(false);
  const fieldId = useId();
  const error = !title.trim() ? "Enter a name for the rubric." : undefined;
  function submit() {
    setAttempted(true);
    if (error) return;
    rename.mutate({ familyId, title: title.trim() }, { onSuccess: () => onRenamed(title.trim()) });
  }
  return (
    <Dialog title="Rename rubric" onClose={rename.isPending ? undefined : onClose}
      actions={<><Button variant="secondary" disabled={rename.isPending} onClick={onClose}>Cancel</Button>
        <Button variant="primary" busy={rename.isPending} onClick={submit}>Save name</Button></>}>
      <form className="signal-group-flow" noValidate onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {rename.isError && <Alert title="The name could not be saved" tone="error" role="alert">
          {rename.error instanceof ApiError ? rename.error.message : "Nothing was saved. Try again."}</Alert>}
        <div className="signal-form-field">
          <label htmlFor={fieldId}>Rubric name</label>
          <p id={`${fieldId}-help`} className="signal-field-hint">Every version of this rubric takes the new name, and reports show it under this name. Its criteria and earlier results do not change.</p>
          <input id={fieldId} className="signal-input" value={title} maxLength={RUBRIC_TITLE_MAX_CHARS}
            aria-invalid={attempted && Boolean(error) || undefined}
            aria-describedby={`${fieldId}-help${attempted && error ? ` ${fieldId}-error` : ""}`}
            onChange={(event) => setTitle(event.target.value)} />
          {attempted && error && <p id={`${fieldId}-error`} role="alert" className="signal-field__error">{error}</p>}
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

function IdentitySection({ rubricId }: { rubricId: number }) {
  const { data, isPending, isError, refetch } = useRubric(rubricId);
  if (isPending) return <p role="status" aria-busy="true" className="signal-field-hint">Loading kind and pass mark</p>;
  if (isError || !isRubricDetail(data)) {
    return (
      <Alert title="Kind and pass mark could not be loaded" tone="error" role="alert">
        <p>Your rubric has not changed.</p>
        <Button variant="secondary" onClick={() => { void refetch(); }}>Try again</Button>
      </Alert>
    );
  }
  return <RubricIdentityForm rubric={data} />;
}

export function ManageRubricPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const historyHeadingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Rubrics - VERIDICAL", headingRef);

  const { data: families, isPending, isError, refetch, isFetching } = useRubricFamilies();
  // The list shows the newest first, so the first one opened is the top one.
  const newestFirst = [...(families ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const defaultFamily = newestFirst.find((item) => item.is_active) ?? newestFirst[0];
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedFamilyId = searchParams.get("family");
  const family = (families ?? []).find((item) => item.rubric_family_id === selectedFamilyId)
    ?? defaultFamily;
  const { data: versions } = useRubricVersions(family?.rubric_family_id);
  const detailQueries = useRubricDetails((families ?? []).map((item) => item.id));
  const details = new Map<number, Rubric>();
  (families ?? []).forEach((item, index) => {
    const data = detailQueries[index]?.data;
    if (isRubricDetail(data)) details.set(item.id, data);
  });
  const activate = useActivateRubric();
  const remove = useDeleteRubric();
  const [uploadTarget, setUploadTarget] = useState<{ familyId?: string; familyLabel?: string; familyTitle?: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [rerunOpen, setRerunOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>();
  const [deleteError, setDeleteError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  // BUG-566: a version with parser items still open cannot be activated
  // here; the instructor checks them on that version's review screen.
  const [blockedVersion, setBlockedVersion] = useState<{ version: RubricListItem; open: number }>();
  const blockedRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (blockedVersion) blockedRef.current?.focus(); }, [blockedVersion]);
  const [liveMessage, setLiveMessage] = useState("");
  const [recentActivation, setRecentActivation] = useState<number>();

  const familyId = family?.rubric_family_id;
  // A rubric the instructor came from may be newer than the cached list (just
  // confirmed); the address keeps naming it until the list has been read again.
  const waitingForRequested = Boolean(selectedFamilyId) && isFetching
    && !(families ?? []).some((item) => item.rubric_family_id === selectedFamilyId);
  useEffect(() => {
    if (!familyId || selectedFamilyId === familyId || waitingForRequested) return;
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set("family", familyId);
      return next;
    }, { replace: true });
  }, [familyId, selectedFamilyId, setSearchParams, waitingForRequested]);

  async function activateVersion(version: RubricListItem) {
    setActionError(undefined);
    setBlockedVersion(undefined);
    try {
      await activate.mutateAsync(version.id);
      setLiveMessage(`Version ${version.version} is now active.`);
      setRecentActivation(version.version);
      historyHeadingRef.current?.focus();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "unresolved_rubric_issues") {
        const ids = cause.details.open_issue_ids;
        setBlockedVersion({ version, open: Array.isArray(ids) ? ids.length : 0 });
        return;
      }
      setActionError(cause instanceof ApiError ? cause.message : "Could not activate this version. Try again.");
    }
  }

  async function deleteVersion() {
    if (!deleteTarget) return;
    setDeleteError(undefined);
    try {
      await remove.mutateAsync(deleteTarget.id);
      setLiveMessage(`Version ${deleteTarget.version} deleted.`);
      setDeleteTarget(undefined);
      historyHeadingRef.current?.focus();
    } catch (cause) {
      setDeleteError(cause instanceof ApiError ? cause.message : "Could not delete this version. Try again.");
    }
  }

  if (isPending) {
    return (
      <div className="signal-route signal-page-flow signal-rubric-studio">
        <PageHeader title="Rubrics" headingRef={headingRef} />
        <div className="signal-desk-loading" role="status" aria-busy="true"><span>Loading rubrics…</span><i /><i /></div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="signal-route signal-page-flow signal-rubric-studio">
        <PageHeader title="Rubrics" headingRef={headingRef} />
        <Alert title="Could not load rubrics" tone="error" role="alert">
          <p>Your rubrics have not changed.</p><Button variant="secondary" onClick={() => refetch()}>Try again</Button>
        </Alert>
      </div>
    );
  }

  if (!family) {
    return (
      <div className="signal-route signal-page-flow signal-rubric-studio">
        <PageHeader title="Rubrics" headingRef={headingRef} />
        <section className="signal-first-use" aria-labelledby="no-format-heading">
          <p className="signal-eyebrow">Rubric</p><h2 id="no-format-heading">No rubric yet</h2>
          <p>Upload a PDF or DOCX. VERIDICAL prepares a draft set of criteria for your review.</p>
          <Button variant="brand" onClick={() => setUploadTarget({})}>Upload rubric</Button>
        </section>
        {uploadTarget && <UploadRubricModal {...uploadTarget} onClose={() => setUploadTarget(null)} />}
      </div>
    );
  }

  const orderedVersions = [...(versions ?? [family])].sort((a, b) => b.version - a.version);
  const latestVersion = orderedVersions[0]?.version ?? family.version;
  const activeVersion = orderedVersions.find((item) => item.is_active);
  const displayVersion = activeVersion ?? orderedVersions[0] ?? family;

  return (
    <div className="signal-route signal-page-flow signal-rubric-studio">
      <PageHeader
        title="Rubrics"
        headingRef={headingRef}
        actions={<Button variant="primary" onClick={() => setUploadTarget({})}>Upload rubric</Button>}
      />

      <p className="signal-live-region" role="status" aria-live="polite">{liveMessage}</p>
      {actionError && <Alert title="Could not update this rubric" tone="error" role="alert">{actionError}</Alert>}
      {blockedVersion && <Alert ref={blockedRef} tabIndex={-1} tone="warning" role="alert"
        title={`Version ${blockedVersion.version.version} has ${blockedVersion.open ? `${blockedVersion.open} ${blockedVersion.open === 1 ? "item" : "items"}` : "items"} to check`}>
        <p>Some level descriptions in this version could not be matched with the document. Check each one before activating it.</p>
        <ActionLink to={`/rubric/${blockedVersion.version.id}/review`}>Review Version {blockedVersion.version.version}</ActionLink>
      </Alert>}

      <div className="signal-rubric-library">
      <RubricList families={families ?? []} selectedId={family.rubric_family_id} details={details} />
      <div className="signal-section-flow signal-rubric-library__detail">
      <section className="signal-active-format signal-vis-rubric-detail" aria-labelledby="active-format-heading">
        <div className="signal-active-format__rail" aria-hidden="true"><span /></div>
        <div className="signal-vis-rubric-detail__main">
          <p className="signal-eyebrow">{activeVersion ? "Active rubric" : "Latest draft"}</p>
          <div className="signal-rubric-name">
            <h2 id="active-format-heading">{displayVersion.title}</h2>
            <Button variant="quiet" onClick={() => setRenaming(true)} aria-label={`Rename ${displayVersion.title}`}><SetupIcon name="pencil" />Rename</Button>
          </div>
          <div className="signal-active-format__facts signal-vis-chips">
            {details.get(displayVersion.id) && <KindChip kind={details.get(displayVersion.id)!.kind} />}
            <VersionState version={displayVersion} latest={latestVersion} />
            <span className="signal-vis-plain">Version {displayVersion.version}</span>
            <span className="signal-vis-plain">{displayVersion.criteria_count} {displayVersion.criteria_count === 1 ? "criterion" : "criteria"}</span>
            <FormatReviewStateTag rubricId={displayVersion.id} />
          </div>
          <div className="signal-active-format__actions signal-vis-actions">
            <ActionLink to={`/rubric/${displayVersion.id}/review`} variant={activeVersion ? "secondary" : "brand"}>
              <SetupIcon name="eye" />{activeVersion ? "View criteria" : "Review and activate"}
            </ActionLink>
            <ActionLink to={`/rubric/${displayVersion.id}/review?source=original`} variant="secondary"><SetupIcon name="file" />View original rubric</ActionLink>
            <Button variant="secondary" onClick={() => setUploadTarget({ familyId: family.rubric_family_id, familyLabel: formatChoiceLabel(displayVersion, families ?? []), familyTitle: displayVersion.title })}><SetupIcon name="upload" />Upload new version</Button>
            {activeVersion && <Button variant="secondary" onClick={() => setRerunOpen(true)}><SetupIcon name="refresh" />{RERUN_FROM_RUBRIC_COPY.action}</Button>}
          </div>
          {!activeVersion && <Alert title="No active version" tone="warning">Review and activate a version before starting manuscript checks.</Alert>}
          {details.get(displayVersion.id) && <RubricSummaryTiles rubric={details.get(displayVersion.id)!} />}
          <IdentitySection rubricId={displayVersion.id} />
          <ProgramControl familyId={family.rubric_family_id} program={displayVersion.program} />
          {/* Kept out of the identity block: a check setting, not what the rubric is. */}
          <Disclosure summary="Check settings for this rubric (citation recency)" variant="boxed">
            <CitationRecencySetting familyId={family.rubric_family_id} rubricId={displayVersion.id} />
          </Disclosure>
        </div>
      </section>

      {recentActivation !== undefined && (
        <Alert title={`Version ${recentActivation} is now active`} tone="success" role="status">
          <p>Existing reports stay with their original version. You can choose which manuscripts to run again.</p>
          <Button variant="secondary" onClick={() => { setRecentActivation(undefined); setRerunOpen(true); }}>Choose manuscripts</Button>
        </Alert>
      )}

      <section className="signal-version-history" aria-labelledby="version-history-heading">
        <div className="signal-section-heading">
          <div><h2 ref={historyHeadingRef} tabIndex={-1} id="version-history-heading">Version history</h2></div>
          <p className="signal-vis-plain">Newest first</p>
        </div>
        <ol>
          {orderedVersions.map((version) => (
            <li key={version.id}>
              <span className="signal-version-history__node" aria-hidden="true" />
              <div className="signal-version-history__summary">
                <p><strong>v{version.version}</strong><span>{version.title}</span></p>
                <span>{formatDate(version.created_at)}</span>
              </div>
              <div className="signal-version-history__facts">
                <VersionState version={version} latest={latestVersion} />
                <span>{version.criteria_count} criteria</span>
                {/* A version that reports depend on cannot be rewritten: the lock says so. */}
                {version.report_count > 0
                  ? <IconChip icon="lock" label={`${version.report_count} pinned ${version.report_count === 1 ? "report" : "reports"}, so this version cannot be rewritten`}>{version.report_count} pinned {version.report_count === 1 ? "report" : "reports"}</IconChip>
                  : <span>0 pinned reports</span>}
              </div>
              <div className="signal-version-history__actions">
                <ActionLink variant="secondary" to={`/rubric/${version.id}/review`} aria-label={`${version.is_active ? "View" : "Review"} criteria for version ${version.version}`}>{version.is_active ? "View criteria" : "Review criteria"}</ActionLink>
                <ActionLink variant="secondary" to={`/rubric/${version.id}/review?source=original`}>View original rubric</ActionLink>
                {!version.is_active && <Button variant="secondary" disabled={activate.isPending} onClick={() => activateVersion(version)}>Activate</Button>}
                {!version.is_active && (version.report_count > 0
                  ? <span>Reports pinned</span>
                  : <Button variant="danger" onClick={() => setDeleteTarget({ id: version.id, version: version.version, title: version.title })}>Delete</Button>)}
              </div>
            </li>
          ))}
        </ol>
      </section>
      </div>
      </div>

      {deleteTarget && (
        <Dialog
          title={`Delete version ${deleteTarget.version}?`}
          onClose={remove.isPending ? undefined : () => setDeleteTarget(undefined)}
          actions={<><Button variant="secondary" disabled={remove.isPending} onClick={() => setDeleteTarget(undefined)}>Cancel</Button><Button variant="danger" busy={remove.isPending} onClick={deleteVersion}>{remove.isPending ? "Deleting" : "Delete version"}</Button></>}
        >
          <div className="signal-dialog-copy" aria-busy={remove.isPending}>
            <p>You are about to permanently delete <strong>{deleteTarget.title}</strong>, version {deleteTarget.version}. This cannot be undone.</p>
            <p>It has no reports pinned to it, so existing readiness reports will not change.</p>
            {remove.isPending && <p role="status">Deleting version {deleteTarget.version}.</p>}
            {deleteError && <Alert title="Could not delete this version" tone="error" role="alert">{deleteError}</Alert>}
          </div>
        </Dialog>
      )}
      {uploadTarget && <UploadRubricModal {...uploadTarget} onClose={() => setUploadTarget(null)} />}
      {renaming && <RenameDialog familyId={family.rubric_family_id} current={displayVersion.title}
        onClose={() => setRenaming(false)} onRenamed={(title) => { setRenaming(false); setLiveMessage(`Renamed to ${title}.`); }} />}
      {rerunOpen && <RerunModal fromRubric onClose={() => setRerunOpen(false)} />}
    </div>
  );
}
