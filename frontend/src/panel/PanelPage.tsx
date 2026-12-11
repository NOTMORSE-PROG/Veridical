// Panel screen (/panel, V-109, spec 4.11; backend V-100 and V-103). The
// instructor organises groups and their panelists, invites panelists with a
// one-time link, and follows who has submitted a score sheet. Nothing here
// shows a panelist's levels: those live on the comparison page.
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ApiError } from "../api/client";
import { GroupEditButton, GroupEditDialog } from "../check/GroupDetailsEdit";
import type { OverviewGroupOut, OverviewPanelistOut, PanelistInviteOut, PanelistOut, SheetState } from "../api/types";
import { formatDate } from "../domain/localDate";
import { groupDisplayName, isNoGroupName } from "../domain/manuscriptLabel";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { StackedBar } from "../ui/charts";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { CountBadge } from "../ui/StatusChip";
import { Tabs } from "../ui/Tabs";
import { tabPanelProps } from "../ui/tabIds";
import { InviteLinkDialog, type IssuedLink } from "./InviteLinkDialog";
import { useSetGroupChair } from "./useChair";
import { EmailText } from "./EmailText";
import { InviteChip } from "./InviteChip";
import { inviteLinkForThisSite, inviteLook, PANEL_NO_GROUP_MEMBER, plural, SHEET_STATE_WORD, sheetStateLine, uniqueInitials } from "./panelWords";
import { groupSheetCounts, orderGroups, SHEET_STATE_LOOK, sheetCountParts } from "./panelVisuals";
import { Disclosure } from "../ui/Disclosure";
import { Avatar, AvatarRow, IconChip, SetupIcon, SplitBar } from "../ui/SetupVisuals";
import {
  type CheckSheetCounts, useCreatePanelist, useGroupCheckSheets, usePanelists, usePanelOverview, useReissueInvite, useRevokeInvite, useSetGroupPanel, useSetPanelistActive,
} from "./usePanel";

type PanelTab = "groups" | "panelists";
const TABS_ID = "panel-tabs";
const PURPOSE = "Assign panelists to groups and follow their score sheets.";

type Task =
  | { kind: "invite"; groupId?: number }
  | { kind: "reissue"; panelist: PanelistOut }
  | { kind: "revoke"; panelist: PanelistOut }
  | { kind: "active"; panelist: PanelistOut; active: boolean }
  | { kind: "assign"; group: OverviewGroupOut }
  | { kind: "chair"; group: OverviewGroupOut; panelistId: number | null }
  | { kind: "remove"; group: OverviewGroupOut; panelistId: number; name: string; state: SheetState };

/** The bucket for manuscripts whose group was never confirmed. It is listed
 * so its sheets stay visible, but never offered as a group to choose. */
function isNoGroup(group: OverviewGroupOut): boolean {
  return isNoGroupName(group.group_name);
}

/** The groups a panelist sits on. The "No group" bucket is named for what it
 * holds, in hint style, so it cannot be read as a group that holds a panel. */
function PanelistGroups({ groups }: { groups: readonly OverviewGroupOut[] }) {
  const named = groups.filter((group) => !isNoGroup(group)).map((group) => group.group_name);
  const bucket = groups.some(isNoGroup);
  if (!named.length && !bucket) return <>None</>;
  return (
    <>
      {named.join(", ")}
      {bucket && <span className={named.length ? "signal-panel-table__detail" : "signal-field-hint"}>{PANEL_NO_GROUP_MEMBER}</span>}
    </>
  );
}

function issued(out: PanelistInviteOut, reissued: boolean): IssuedLink {
  return { name: out.panelist.display_name, url: inviteLinkForThisSite(out.invite_url), expiresAt: out.invite_expires_at, reissued };
}

function errorMessage(error: unknown): string | null {
  if (!error) return null;
  return error instanceof ApiError ? error.message : "Nothing was changed. Try again.";
}

export function PanelPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Panel - VERIDICAL", headingRef);
  const [params, setParams] = useSearchParams();
  const tab: PanelTab = params.get("tab") === "panelists" ? "panelists" : "groups";
  const overview = usePanelOverview();
  const checkSheets = useGroupCheckSheets();
  const panelists = usePanelists();
  const [task, setTask] = useState<Task | null>(null);
  // The link is kept here only while its dialog is open.
  const [link, setLink] = useState<IssuedLink | null>(null);
  const [status, setStatus] = useState("");
  // The account and its link were made but the group could not be set. Kept
  // on the page, with a retry, after the dialogs close.
  const [assignFailure, setAssignFailure] = useState<AssignFailure | null>(null);

  // A message is about the group or tab it was made on; moving to another
  // one clears it, so it is never read as news about the new selection.
  const selectedGroupParam = params.get("group");
  useEffect(() => { setStatus(""); }, [selectedGroupParam, tab]);

  const groups = useMemo(() => overview.data?.items ?? [], [overview.data]);
  const accounts = useMemo(() => panelists.data?.items ?? [], [panelists.data]);
  const byId = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);

  function selectTab(next: PanelTab) {
    const nextParams = new URLSearchParams(params);
    if (next === "groups") nextParams.delete("tab"); else nextParams.set("tab", next);
    setParams(nextParams);
  }

  const firstUse = panelists.isSuccess && accounts.length === 0;
  // On first use the explanation panel holds the one invite button.
  const header = (
    <PageHeader
      title="Panel"
      headingRef={headingRef}
      purpose={<p>{PURPOSE}</p>}
      actions={firstUse ? undefined : <Button variant="primary" onClick={() => setTask({ kind: "invite" })}><SetupIcon name="person-plus" />Invite panelist</Button>}
    />
  );

  return (
    <div className="signal-route signal-page-flow signal-panel-page">
      {header}
      <p role="status" aria-live="polite" className={status ? "signal-field-hint" : "signal-visually-hidden"}>{status}</p>
      {assignFailure && (
        <AssignRetry failure={assignFailure} groups={groups}
          onDone={(message) => { setAssignFailure(null); setStatus(message); }} />
      )}
      {firstUse && (
        <Panel title="No panelists yet" flow="none">
          <div className="signal-panel-first-use">
            <div className="signal-copy-flow">
              <p>Invite each panel member with a one-time link. They set a password and get their own score sheets for the groups you assign them.</p>
              <p>VERIDICAL does not send email. You copy the link and pass it on yourself.</p>
              <div><Button variant="primary" onClick={() => setTask({ kind: "invite" })}>Invite panelist</Button></div>
            </div>
          </div>
        </Panel>
      )}
      <Tabs
        tabs={[
          { id: "groups", label: "Groups", count: overview.data?.total },
          { id: "panelists", label: "Panelists", count: panelists.data?.total },
        ]}
        value={tab}
        onChange={selectTab}
        label="Panel views"
        idPrefix={TABS_ID}
      />
      <div {...tabPanelProps(TABS_ID, tab)}>
        {tab === "groups"
          ? <GroupsTab overview={overview} accounts={accounts} byId={byId} checks={checkSheets} onTask={setTask} />
          : <PanelistsTab panelists={panelists} groups={groups} onTask={setTask} />}
      </div>

      {task?.kind === "invite" && (
        <InviteDialog groups={groups} initialGroupId={task.groupId} onClose={() => setTask(null)}
          onCreated={(out, groupName, failedGroup) => {
            setTask(null);
            setLink(issued(out, false));
            setStatus(groupName
              ? `${out.panelist.display_name} was invited and assigned to ${groupName}.`
              : `${out.panelist.display_name} was invited. They are not on any group's panel yet.`);
            if (failedGroup) setAssignFailure({ panelistId: out.panelist.id, name: out.panelist.display_name, ...failedGroup });
          }} />
      )}
      {task?.kind === "reissue" && (
        <ReissueDialog panelist={task.panelist} onClose={() => setTask(null)}
          onIssued={(out) => { setTask(null); setLink(issued(out, true)); setStatus(`A new link was issued for ${out.panelist.display_name}.`); }} />
      )}
      {task?.kind === "revoke" && (
        <RevokeDialog panelist={task.panelist} onClose={() => setTask(null)}
          onDone={(name) => { setTask(null); setStatus(`The invite for ${name} was revoked.`); }} />
      )}
      {task?.kind === "active" && (
        <ActiveDialog panelist={task.panelist} active={task.active} onClose={() => setTask(null)}
          onDone={(message) => { setTask(null); setStatus(message); }} />
      )}
      {task?.kind === "assign" && (
        <AssignDialog group={task.group} accounts={accounts} onClose={() => setTask(null)}
          onInvite={() => setTask({ kind: "invite", groupId: task.group.group_id })}
          onDone={(message) => { setTask(null); setStatus(message); }} />
      )}
      {task?.kind === "chair" && (
        <ChairDialog group={task.group} panelistId={task.panelistId} onClose={() => setTask(null)} onDone={(message) => { setTask(null); setStatus(message); }} />
      )}
      {task?.kind === "remove" && (
        <RemoveDialog group={task.group} panelistId={task.panelistId} name={task.name} state={task.state}
          onClose={() => setTask(null)} onDone={(message) => { setTask(null); setStatus(message); }} />
      )}
      {link && <InviteLinkDialog link={link} onClose={() => setLink(null)} />}
    </div>
  );
}

// ---- groups ----------------------------------------------------------------

function GroupsTab({ overview, accounts, byId, checks, onTask }: {
  overview: ReturnType<typeof usePanelOverview>;
  accounts: PanelistOut[];
  byId: ReadonlyMap<number, PanelistOut>;
  checks: ReturnType<typeof useGroupCheckSheets>;
  onTask: (task: Task) => void;
}) {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const searchId = useId();
  if (overview.isPending) return <Panel><Skeleton label="Loading groups" lines={4} /></Panel>;
  if (overview.isError) {
    return (
      <Alert title="Groups could not be loaded" tone="error" role="alert">
        <p>Your work has not changed.</p>
        <Button variant="secondary" onClick={() => { void overview.refetch(); }}>Try again</Button>
      </Alert>
    );
  }
  const groups = overview.data.items;
  if (groups.length === 0) {
    return (
      <Panel flow="none">
        <EmptyState title="No groups yet" action={<ActionLink to="/dashboard" variant="secondary">Open Manuscripts</ActionLink>}>
          <p>Groups are created when you add a manuscript.</p>
        </EmptyState>
      </Panel>
    );
  }
  // Earlier finished checks of the group that have score sheets, besides the latest.
  const earlierWithSheets = (group: OverviewGroupOut) => (checks.byGroup.get(group.group_id) ?? [])
    .filter((check) => check.checkRunId !== group.latest_check?.check_run_id && check.sheets > 0).length;
  // Groups with sheets still out or panelists come first, so the page never
  // opens on an empty group while another one has work waiting.
  const ordered = orderGroups(groups, earlierWithSheets);
  const filtered = query.trim()
    ? ordered.filter((group) => groupDisplayName(group.group_name).toLowerCase().includes(query.trim().toLowerCase()))
    : ordered;
  const requested = Number(params.get("group"));
  const selected = groups.find((group) => group.group_id === requested) ?? filtered[0] ?? ordered[0];

  function select(groupId: number) {
    const next = new URLSearchParams(params);
    next.set("group", String(groupId));
    setParams(next, { replace: true });
  }

  return (
    <div className="signal-panel-groups">
      <Panel title="Groups" headingLevel={2} flush className="signal-panel-groups__list">
        <div className="signal-panel-groups__search">
          <label htmlFor={searchId} className="signal-text-label">Search groups</label>
          <input id={searchId} type="search" className="signal-input" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        {filtered.length === 0 ? (
          <p className="signal-panel-groups__none">No group matches "{query.trim()}". <button type="button" className="signal-link-button" onClick={() => setQuery("")}>Clear search</button></p>
        ) : (
          <ul className="signal-panel-groups__items">
            {filtered.map((group) => {
              const counts = groupSheetCounts(group);
              const chair = chairOf(group);
              const current = group.group_id === selected.group_id;
              const initials = uniqueInitials(group.panelists.map((member) => member.display_name));
              return (
                <li key={group.group_id}>
                  <button type="button" className="signal-panel-groups__item signal-vis-group-card" aria-current={current ? "true" : undefined} onClick={() => select(group.group_id)}>
                    <span className="signal-panel-groups__name">{groupDisplayName(group.group_name)}</span>
                    {group.panelists.length === 0
                      ? <IconChip icon="person-off">No panelists yet</IconChip>
                      : <AvatarRow people={group.panelists.map((member, index) => ({ key: member.panelist_id, initials: initials[index] }))}
                        label={plural(group.panelists.length, "panelist", "panelists")} />}
                    {group.panelists.length > 0 && (chair
                      ? <IconChip icon="check" tone="success">Chair: {chair.display_name}</IconChip>
                      : <IconChip icon="clock">No chair yet</IconChip>)}
                    {group.latest_check && group.panelists.length > 0 && (
                      <SplitBar parts={sheetCountParts(counts)} label={`Latest check: ${counts.submitted} of ${group.panelists.length} sheets submitted`} />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
      <GroupDetail group={selected} accounts={accounts} byId={byId} checks={checks.byGroup.get(selected.group_id) ?? []} checksPending={checks.isPending} onTask={onTask} />
    </div>
  );
}

/** The group's chair as the overview reports it, by the mark on the member
 * or by the group's chair id. A switched-off chair is still named, so the
 * page says who needs replacing. */
function chairOf(group: OverviewGroupOut): OverviewPanelistOut | undefined {
  return group.panelists.find((member) => member.is_chair) ?? group.panelists.find((member) => member.panelist_id === group.chair_id);
}

function ChairChoice({ group, member, locked, onChoose }: { group: OverviewGroupOut; member: OverviewPanelistOut; locked?: boolean; onChoose: (panelistId: number) => void }) {
  const isChair = chairOf(group)?.panelist_id === member.panelist_id;
  const off = Boolean(member.deactivated_at);
  return (
    <label className="signal-panel-members__chair">
      <input type="radio" name={`chair-${group.group_id}`} checked={isChair} disabled={locked || (off && !isChair)}
        aria-label={`Chair: ${member.display_name}`} onChange={() => onChoose(member.panelist_id)} />
      {" "}Chair{off ? " (account switched off)" : ""}
    </label>
  );
}

const CHAIR_LOCK_REASON = "A result is recorded for the latest check, so the chair and the panel are fixed. The chair reopens the result first.";

/** One panelist: the name, the chair mark and the sheet state. Everything
 * else about them sits behind Manage, so a row never has more than three things. */
function MemberRow({ group, member, initials, account, state, hasCheck, locked, onTask }: {
  group: OverviewGroupOut;
  member: OverviewPanelistOut;
  initials: string;
  account: PanelistOut | undefined;
  state: SheetState;
  hasCheck: boolean;
  locked: boolean;
  onTask: (task: Task) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const look = SHEET_STATE_LOOK[state];
  const isChair = chairOf(group)?.panelist_id === member.panelist_id;
  const groupName = groupDisplayName(group.group_name);
  return (
    <li className="signal-panel-members__row">
      <span className="signal-panel-members__name signal-vis-person">
        <Avatar initials={initials} />
        <span className="signal-panel-members__label">{member.display_name}</span>
        {isChair && <IconChip icon="check" tone="success">Chair</IconChip>}
      </span>
      {hasCheck
        ? <IconChip icon={look.icon} tone={look.tone}>{sheetStateLine(state)}</IconChip>
        : <IconChip icon="clock">Sheet opens after the check</IconChip>}
      <Button variant="quiet" aria-expanded={open} aria-controls={panelId} aria-label={`Manage ${member.display_name}`} onClick={() => setOpen(!open)}>Manage</Button>
      {open && (
        <div id={panelId} className="signal-panel-members__more">
          {account && <InviteChip panelist={account} />}
          <ChairChoice group={group} member={member} locked={locked} onChoose={(panelistId) => onTask({ kind: "chair", group, panelistId })} />
          <Button variant="quiet" disabled={locked} aria-label={`Remove ${member.display_name} from ${groupName}`}
            onClick={() => onTask({ kind: "remove", group, panelistId: member.panelist_id, name: member.display_name, state })}>
            <SetupIcon name="person-off" />Remove
          </Button>
          {locked && <p className="signal-field-hint">{CHAIR_LOCK_REASON}</p>}
        </div>
      )}
    </li>
  );
}

function GroupDetail({ group, byId, checks, checksPending, onTask }: {
  group: OverviewGroupOut;
  accounts: PanelistOut[];
  byId: ReadonlyMap<number, PanelistOut>;
  checks: CheckSheetCounts[];
  checksPending: boolean;
  onTask: (task: Task) => void;
}) {
  const latest = group.latest_check;
  const states = new Map(latest?.sheets.map((sheet) => [sheet.panelist_id, sheet.state]) ?? []);
  const counts = groupSheetCounts(group);
  const initials = uniqueInitials(group.panelists.map((member) => member.display_name));
  const allIn = group.panelists.length > 0 && counts.submitted === group.panelists.length;
  const [editing, setEditing] = useState(false);
  const recorded = Boolean(latest?.result);
  return (
    <section className="signal-panel-groups__detail signal-section-flow" aria-labelledby={`group-${group.group_id}-title`}>
      <Panel
        title={groupDisplayName(group.group_name)}
        headingId={`group-${group.group_id}-title`}
        headingLevel={2}
        actions={isNoGroup(group) ? undefined : <>
          <GroupEditButton onClick={() => setEditing(true)} />
          <Button variant="secondary" onClick={() => onTask({ kind: "assign", group })}><SetupIcon name="person-plus" />Assign panelist</Button>
        </>}
      >
        {editing && <GroupEditDialog groupId={group.group_id} onClose={() => setEditing(false)} />}
        {isNoGroup(group) && (
          <p>
            These manuscripts have no confirmed group, so no one new can be assigned to them here. Confirm each manuscript's group under Manuscripts first.
            {group.panelists.length > 0 && ` ${earlierPanelText(group.panelists.map((member) => byId.get(member.panelist_id)))}`}
          </p>
        )}
        <p className="signal-vis-chips">
          {latest
            ? <IconChip icon="check" tone="success">Latest finished check: Check {latest.check_run_id}{latest.finished_at ? `, ${formatDate(latest.finished_at)}` : ""}</IconChip>
            : <IconChip icon="clock">No finished check yet</IconChip>}
          {recorded && <IconChip icon="check" tone="success">Result recorded</IconChip>}
        </p>
        {recorded && <p className="signal-field-hint">{CHAIR_LOCK_REASON}</p>}
        <h3 className="signal-panel-subhead">Panelists</h3>
        {group.panelists.length > 0 && <p className="signal-field-hint">One panelist is the chair. The chair records the group's result after the sheets are in.</p>}
        {group.panelists.length === 0 ? (
          <p>No panelists are assigned to this group yet.</p>
        ) : (
          <ul className="signal-panel-members" role="radiogroup" aria-label={`Chair of ${groupDisplayName(group.group_name)}`}>
            {group.panelists.map((member, index) => (
              <MemberRow key={member.panelist_id} group={group} member={member} initials={initials[index]} account={byId.get(member.panelist_id)}
                state={states.get(member.panelist_id) ?? "not_started"} hasCheck={Boolean(latest)} locked={recorded} onTask={onTask} />
            ))}
          </ul>
        )}
        {group.panelists.length > 0 && !isNoGroup(group) && (
          <label className="signal-panel-members__none">
            <input type="radio" name={`chair-${group.group_id}`} checked={!chairOf(group)} disabled={recorded} onChange={() => onTask({ kind: "chair", group, panelistId: null })} />
            {" "}No chair
          </label>
        )}
      </Panel>
      <Panel title="Score sheets" headingLevel={3}>
        {!latest ? <p>Score sheets open when this group's check has finished.</p>
          : group.panelists.length === 0 && checks.every((check) => check.sheets === 0) ? <p>No panelists are assigned, so no score sheets are expected.</p>
            : <>
              <StackedBar
                label={`Latest check ${latest.check_run_id}: ${counts.submitted} of ${group.panelists.length} sheets submitted`}
                segments={[
                  { label: SHEET_STATE_WORD.submitted, value: counts.submitted, series: "a" },
                  { label: SHEET_STATE_WORD.draft, value: counts.started, series: "b" },
                  { label: SHEET_STATE_WORD.not_started, value: counts.notStarted, series: "c" },
                ]}
              />
              <CheckSheetList latestId={latest.check_run_id} checks={checks} pending={checksPending} allInLatest={allIn}
                latestCounts={{ onPanel: group.panelists.length, submitted: counts.submitted, drafts: counts.started }} />
            </>}
      </Panel>
    </section>
  );
}

/** Who on the "No group" bucket's old panel can still open its sheets. Only
 * an account with a password set that is not switched off can sign in. An
 * invite not accepted yet and a switched-off account are named apart: the
 * first may still sign in later, the second only after it is reactivated.
 * Says nothing it cannot know while the accounts are not loaded. */
function earlierPanelText(accounts: readonly (PanelistOut | undefined)[]): string {
  const total = accounts.length;
  const lead = total === 1 ? "The panelist below was assigned earlier." : `The ${total} panelists below were assigned earlier.`;
  if (accounts.some((account) => account === undefined)) return lead;
  const switchedOff = accounts.filter((account) => account?.deactivated_at).length;
  const canSignIn = accounts.filter((account) => account?.has_password && !account.deactivated_at).length;
  const notAccepted = total - canSignIn - switchedOff;
  if (canSignIn === total) return `${lead} ${total === 1 ? "They can" : "They can each"} open these score sheets until you remove them.`;
  if (total === 1) {
    return switchedOff
      ? `${lead} Their account is switched off, so they cannot sign in or open these score sheets.`
      : `${lead} They have not accepted their invite yet, so they cannot sign in or open these score sheets.`;
  }
  const parts = [lead];
  if (canSignIn > 0) parts.push(`${canSignIn} can sign in and open these score sheets until you remove them.`);
  if (notAccepted > 0) parts.push(`${notAccepted} ${notAccepted === 1 ? "has" : "have"} not accepted their invite yet, so cannot sign in.`);
  if (switchedOff > 0) parts.push(`${switchedOff} ${switchedOff === 1 ? "is" : "are"} switched off and cannot sign in.`);
  return parts.join(" ");
}

/** Every finished check of the group that has score sheets, newest first,
 * with its counts and a way to its comparison. The latest check is listed
 * even before anyone opens a sheet. */
function CheckSheetList({ latestId, checks, pending, allInLatest, latestCounts }: {
  latestId: number;
  checks: CheckSheetCounts[];
  pending: boolean;
  allInLatest: boolean;
  // The latest check's counts as the group's own summary gives them. The
  // latest row reads these, so it always agrees with the bar above it.
  latestCounts: Pick<CheckSheetCounts, "onPanel" | "submitted" | "drafts">;
}) {
  const shown = checks
    .filter((check) => check.checkRunId === latestId || check.sheets > 0)
    .map((check) => check.checkRunId === latestId ? { ...check, ...latestCounts } : check);
  if (!shown.some((check) => check.checkRunId === latestId)) {
    shown.unshift({ checkRunId: latestId, finishedAt: null, sheets: 0, ...latestCounts });
  }
  return (
    <>
      {pending && <p className="signal-field-hint" role="status">Reading the sheets of earlier checks</p>}
      <ul className="signal-panel-checks">
        {shown.map((check) => (
          <li key={check.checkRunId}>
            <span className="signal-panel-checks__name">
              Check {check.checkRunId}{check.checkRunId === latestId ? " (latest)" : ""}{check.finishedAt ? `, ${formatDate(check.finishedAt)}` : ""}
            </span>
            <span>{check.submitted} of {check.onPanel} {check.onPanel === 1 ? "sheet" : "sheets"} submitted{check.drafts > 0 ? `, ${check.drafts} ${SHEET_STATE_WORD.draft.toLowerCase()}` : ""}</span>
            <ActionLink to={`/panel/checks/${check.checkRunId}`} variant={check.checkRunId === latestId && allInLatest ? "primary" : "secondary"}
              aria-label={`Open panel comparison for check ${check.checkRunId}`}>
              Open panel comparison
            </ActionLink>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---- panelists -------------------------------------------------------------

function PanelistsTab({ panelists, groups, onTask }: {
  panelists: ReturnType<typeof usePanelists>;
  groups: OverviewGroupOut[];
  onTask: (task: Task) => void;
}) {
  if (panelists.isPending) return <Panel><Skeleton label="Loading panelists" lines={4} /></Panel>;
  if (panelists.isError) {
    return (
      <Alert title="Panelists could not be loaded" tone="error" role="alert">
        <p>Your work has not changed.</p>
        <Button variant="secondary" onClick={() => { void panelists.refetch(); }}>Try again</Button>
      </Alert>
    );
  }
  const items = panelists.data.items;
  const tableInitials = uniqueInitials(items.map((panelist) => panelist.display_name));
  if (items.length === 0) {
    return (
      <Panel flow="none">
        <EmptyState title="No panelists yet" action={<Button variant="secondary" onClick={() => onTask({ kind: "invite" })}>Invite panelist</Button>}>
          <p>Invite each panel member with a one-time link.</p>
        </EmptyState>
      </Panel>
    );
  }
  return (
    <Panel flush title="Panelists" headingLevel={2} count={<CountBadge value={items.length} label={`, ${plural(items.length, "panelist", "panelists")}`} />}>
      {/* Said once here instead of on every row. */}
      <Disclosure summary="Forgotten password" className="signal-vis-table-help">
        <p className="signal-field-hint">Issue a new link for that panelist: it is also how a forgotten password is reset.</p>
      </Disclosure>
      <div className="signal-points-table__scroll" role="region" aria-label="Panelists table" tabIndex={0}>
        <table className="signal-points-table signal-panel-table">
          <caption className="signal-visually-hidden">Your panelists, their invite state and groups</caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Invite</th>
              <th scope="col">Groups</th>
              <th scope="col"><span className="signal-visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {items.map((panelist, index) => {
              const look = inviteLook(panelist);
              const memberOf = groups.filter((group) => group.panelists.some((member) => member.panelist_id === panelist.id));
              return (
                <tr key={panelist.id}>
                  <th scope="row"><span className="signal-vis-person"><Avatar initials={tableInitials[index]} />{panelist.display_name}</span></th>
                  <td><EmailText email={panelist.email} /></td>
                  <td>
                    <InviteChip panelist={panelist} />
                    {look.detail && <span className="signal-panel-table__detail">{look.detail}</span>}
                  </td>
                  <td><PanelistGroups groups={memberOf} /></td>
                  <td>
                    <div className="signal-control-cluster signal-panel-row-actions">
                      {panelist.deactivated_at ? (
                        <Button variant="quiet" onClick={() => onTask({ kind: "active", panelist, active: true })}><SetupIcon name="power" />Reactivate account</Button>
                      ) : <>
                        <Button variant="quiet" onClick={() => onTask({ kind: "reissue", panelist })}><SetupIcon name="link" />Issue a new link</Button>
                        {panelist.invite_state === "pending" && (
                          <Button variant="quiet" onClick={() => onTask({ kind: "revoke", panelist })}><SetupIcon name="minus" />Revoke link</Button>
                        )}
                        <Button variant="quiet" onClick={() => onTask({ kind: "active", panelist, active: false })}><SetupIcon name="power" />Deactivate account</Button>
                      </>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ---- dialogs ---------------------------------------------------------------

interface AssignFailure {
  panelistId: number;
  name: string;
  groupId: number;
  groupName: string;
  error: string;
}

function AssignRetry({ failure, groups, onDone }: { failure: AssignFailure; groups: OverviewGroupOut[]; onDone: (message: string) => void }) {
  const assign = useSetGroupPanel(failure.groupId);
  const group = groups.find((item) => item.group_id === failure.groupId);
  const members = group?.panelists.map((member) => member.panelist_id) ?? [];
  const error = assign.error ? errorMessage(assign.error) : failure.error;
  return (
    <Alert title={`${failure.name} was invited, but was not added to ${failure.groupName}`} tone="warning" role="alert">
      {error && <p>{error}</p>}
      <Button variant="secondary" busy={assign.isPending}
        onClick={() => assign.mutate(members.includes(failure.panelistId) ? members : [...members, failure.panelistId], {
          onSuccess: () => onDone(`${failure.name} was added to ${failure.groupName}.`),
        })}>
        Add {failure.name} to {failure.groupName} again
      </Button>
    </Alert>
  );
}

function InviteDialog({ groups, initialGroupId, onClose, onCreated }: {
  groups: OverviewGroupOut[];
  initialGroupId?: number;
  onClose: () => void;
  onCreated: (out: PanelistInviteOut, groupName: string | null, failedGroup?: { groupId: number; groupName: string; error: string }) => void;
}) {
  const create = useCreatePanelist();
  const ids = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [groupId, setGroupId] = useState<number | "">(initialGroupId ?? "");
  const [attempted, setAttempted] = useState(false);
  const group = groups.find((item) => item.group_id === groupId);
  const assign = useSetGroupPanel(group?.group_id ?? 0);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  const emailInUse = create.error instanceof ApiError && create.error.code === "email_in_use";
  const nameError = attempted && !name.trim() ? "Enter the panelist's name." : null;
  const emailError = attempted && !email.trim() ? "Enter the panelist's email address."
    : emailInUse ? "This email already belongs to an account."
      : create.error instanceof ApiError && create.error.fields.includes("email") ? create.error.fieldMessages.get("email") ?? null : null;
  const otherError = create.error && !emailInUse && !(create.error instanceof ApiError && create.error.fields.includes("email"))
    ? errorMessage(create.error) : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!name.trim()) return nameRef.current?.focus();
    if (!email.trim()) return emailRef.current?.focus();
    create.mutate({ display_name: name.trim(), email: email.trim() }, {
      onSuccess: (out) => {
        // The link is handed to the page once; the mutation keeps no copy.
        create.reset();
        if (!group) return onCreated(out, null);
        // The account and its link exist; the group is a second request.
        assign.mutate([...group.panelists.map((member) => member.panelist_id), out.panelist.id], {
          onSuccess: () => onCreated(out, group.group_name),
          onError: (error) => onCreated(out, null, { groupId: group.group_id, groupName: group.group_name, error: errorMessage(error) ?? "" }),
        });
      },
      onError: (error) => { if (error instanceof ApiError && error.code === "email_in_use") emailRef.current?.focus(); },
    });
  }

  return (
    <Dialog
      title="Invite panelist"
      onClose={create.isPending ? undefined : onClose}
      initialFocus="first-field"
      footerNote="VERIDICAL does not send email. You get a one-time link to pass on yourself."
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={create.isPending}>Cancel</Button>
        <Button variant="primary" type="submit" form={`${ids}-form`} busy={create.isPending || assign.isPending}>Create invite</Button>
      </>}
    >
      {otherError && <Alert title={otherError} tone="error" role="alert" />}
      <form id={`${ids}-form`} noValidate onSubmit={submit} className="signal-form">
        <div className="signal-field">
          <label htmlFor={`${ids}-name`}>Name</label>
          <input ref={nameRef} id={`${ids}-name`} type="text" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)}
            aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? `${ids}-name-error` : undefined} />
          {nameError && <p id={`${ids}-name-error`} className="signal-field__error" role="alert">{nameError}</p>}
        </div>
        <div className="signal-field">
          <label htmlFor={`${ids}-email`}>Email</label>
          <input ref={emailRef} id={`${ids}-email`} type="email" autoComplete="off" value={email}
            onChange={(event) => { setEmail(event.target.value); if (create.isError) create.reset(); }}
            aria-invalid={emailError ? true : undefined} aria-describedby={`${ids}-email-help${emailError ? ` ${ids}-email-error` : ""}`} />
          <p id={`${ids}-email-help`} className="signal-field-hint">The panelist signs in with this address.</p>
          {emailError && <p id={`${ids}-email-error`} className="signal-field__error" role="alert">{emailError}</p>}
        </div>
        {groups.some((item) => !isNoGroup(item)) && (
          <div className="signal-field">
            <label htmlFor={`${ids}-group`}>Assign to group (optional)</label>
            <select id={`${ids}-group`} className="signal-input" value={groupId} onChange={(event) => setGroupId(event.target.value ? Number(event.target.value) : "")}>
              <option value="">Do not assign a group yet</option>
              {/* "No group" is where manuscripts without a group wait; it is not a group to assign. */}
              {groups.filter((item) => !isNoGroup(item)).map((item) => <option key={item.group_id} value={item.group_id}>{item.group_name}</option>)}
            </select>
          </div>
        )}
      </form>
    </Dialog>
  );
}

function ReissueDialog({ panelist, onClose, onIssued }: { panelist: PanelistOut; onClose: () => void; onIssued: (out: PanelistInviteOut) => void }) {
  const reissue = useReissueInvite();
  return (
    <Dialog
      title={`Issue a new link for ${panelist.display_name}?`}
      onClose={reissue.isPending ? undefined : onClose}
      initialFocus="safe-action"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={reissue.isPending}>Keep the current link</Button>
        <Button variant="primary" busy={reissue.isPending} onClick={() => reissue.mutate(panelist.id, { onSuccess: (out) => { reissue.reset(); onIssued(out); } })}>Issue a new link</Button>
      </>}
    >
      {reissue.error && <Alert title={errorMessage(reissue.error) ?? ""} tone="error" role="alert" />}
      <p>Any earlier link for {panelist.display_name} stops working at once.</p>
      {panelist.has_password && <p>Use this when they forgot their password: the new link lets them choose a new one. Their current password keeps working until they use it.</p>}
    </Dialog>
  );
}

function RevokeDialog({ panelist, onClose, onDone }: { panelist: PanelistOut; onClose: () => void; onDone: (name: string) => void }) {
  const revoke = useRevokeInvite();
  return (
    <Dialog
      title="Revoke link"
      onClose={revoke.isPending ? undefined : onClose}
      initialFocus="safe-action"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={revoke.isPending}>Keep invite</Button>
        <Button variant="danger" busy={revoke.isPending} onClick={() => revoke.mutate(panelist.id, { onSuccess: () => onDone(panelist.display_name) })}>Revoke link</Button>
      </>}
    >
      {revoke.error && <Alert title={errorMessage(revoke.error) ?? ""} tone="error" role="alert" />}
      <p>Revoke the invite for {panelist.display_name}? The link stops working at once.</p>
    </Dialog>
  );
}

function ActiveDialog({ panelist, active, onClose, onDone }: { panelist: PanelistOut; active: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const change = useSetPanelistActive();
  const name = panelist.display_name;
  return (
    <Dialog
      title={active ? `Reactivate ${name}?` : `Deactivate ${name}?`}
      onClose={change.isPending ? undefined : onClose}
      initialFocus="safe-action"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={change.isPending}>{active ? "Keep deactivated" : "Keep active"}</Button>
        <Button variant={active ? "primary" : "danger"} busy={change.isPending}
          onClick={() => change.mutate({ panelistId: panelist.id, active }, {
            onSuccess: () => onDone(active ? `${name} can sign in again.` : `${name} can no longer sign in.`),
          })}>
          {active ? "Reactivate account" : "Deactivate account"}
        </Button>
      </>}
    >
      {change.error && <Alert title={errorMessage(change.error) ?? ""} tone="error" role="alert" />}
      {active
        ? <p>{name} can sign in again and reach the score sheets of the groups they are assigned to.</p>
        : <p>{name} is signed out and cannot sign in or open any score sheet. Any open invite link stops working. Score sheets they already saved are kept.</p>}
    </Dialog>
  );
}

function AssignDialog({ group, accounts, onClose, onInvite, onDone }: {
  group: OverviewGroupOut;
  accounts: PanelistOut[];
  onClose: () => void;
  onInvite: () => void;
  onDone: (message: string) => void;
}) {
  const assign = useSetGroupPanel(group.group_id);
  const ids = useId();
  const assigned = new Set(group.panelists.map((member) => member.panelist_id));
  const options = accounts.filter((account) => !account.deactivated_at && !assigned.has(account.id));
  const [choice, setChoice] = useState<number | "">(options[0]?.id ?? "");
  const chosen = options.find((account) => account.id === choice);

  return (
    <Dialog
      title={`Assign a panelist to ${group.group_name}`}
      onClose={assign.isPending ? undefined : onClose}
      initialFocus="first-field"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={assign.isPending}>Cancel</Button>
        <Button variant="primary" busy={assign.isPending} disabled={!chosen}
          onClick={() => chosen && assign.mutate([...assigned, chosen.id], {
            onSuccess: () => onDone(`${chosen.display_name} was assigned to ${group.group_name}.`),
          })}>
          Assign panelist
        </Button>
      </>}
    >
      {assign.error && <Alert title={errorMessage(assign.error) ?? ""} tone="error" role="alert" />}
      {options.length === 0 ? (
        <p>Every active panelist is already on this group's panel.</p>
      ) : (
        <div className="signal-field">
          <label htmlFor={`${ids}-panelist`}>Panelist</label>
          <select id={`${ids}-panelist`} className="signal-input" value={choice} onChange={(event) => setChoice(Number(event.target.value))}>
            {options.map((account) => <option key={account.id} value={account.id}>{account.display_name} ({account.email})</option>)}
          </select>
          <p className="signal-field-hint">They can open this group's score sheets once its check has finished.</p>
        </div>
      )}
      <p><button type="button" className="signal-link-button" onClick={onInvite}>Invite a new panelist</button></p>
    </Dialog>
  );
}

function RemoveDialog({ group, panelistId, name, state, onClose, onDone }: {
  group: OverviewGroupOut;
  panelistId: number;
  name: string;
  state: SheetState;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const assign = useSetGroupPanel(group.group_id);
  const remaining = group.panelists.map((member) => member.panelist_id).filter((id) => id !== panelistId);
  return (
    <Dialog
      title="Remove panelist"
      onClose={assign.isPending ? undefined : onClose}
      initialFocus="safe-action"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={assign.isPending}>Keep panelist</Button>
        <Button variant="danger" busy={assign.isPending}
          onClick={() => assign.mutate(remaining, { onSuccess: () => onDone(`${name} was removed from ${groupDisplayName(group.group_name)}.`) })}>
          Remove panelist
        </Button>
      </>}
    >
      {assign.error && <Alert title={errorMessage(assign.error) ?? ""} tone="error" role="alert" />}
      <p>Remove {name} from {groupDisplayName(group.group_name)}?{state !== "not_started" ? " Their score sheet is kept in the record." : ""}</p>
      <p>They can no longer open this group's score sheets. Assigning them again lets them carry on.</p>
    </Dialog>
  );
}

/** Confirms naming, replacing or clearing a group's chair, saying who the old
 * chair is so a replacement is never a surprise. */
function ChairDialog({ group, panelistId, onClose, onDone }: {
  group: OverviewGroupOut;
  panelistId: number | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const setChair = useSetGroupChair(group.group_id);
  const groupName = groupDisplayName(group.group_name);
  const previous = chairOf(group);
  const next = group.panelists.find((member) => member.panelist_id === panelistId);
  const title = next ? `Name ${next.display_name} chair of ${groupName}?` : `Leave ${groupName} without a chair?`;
  const message = next ? `${next.display_name} is now the chair of ${groupName}.` : `${groupName} has no chair now.`;
  return (
    <Dialog
      title={title}
      onClose={setChair.isPending ? undefined : onClose}
      initialFocus="safe-action"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={setChair.isPending}>Keep as it is</Button>
        <Button variant="primary" busy={setChair.isPending}
          onClick={() => setChair.mutate(panelistId, { onSuccess: () => onDone(message) })}>
          {next ? "Name chair" : "Clear chair"}
        </Button>
      </>}
    >
      {setChair.error && <Alert title={errorMessage(setChair.error) ?? ""} tone="error" role="alert" />}
      {next && previous && previous.panelist_id !== next.panelist_id && <p>{previous.display_name} will no longer be the chair. A group has one chair at a time.</p>}
      {next && !previous && <p>The group has no chair now.</p>}
      {!next && previous && <p>{previous.display_name} will no longer be the chair, and nobody can record this group's result until you name another.</p>}
      <p>The chair records the group's result. The other panelists still fill in their own score sheets.</p>
    </Dialog>
  );
}
