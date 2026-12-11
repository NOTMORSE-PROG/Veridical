// What a Manuscripts row draws, worked out from the row itself: where the
// manuscript is in the six steps, and which rubrics its finished check
// applied. Nothing is guessed: when a fact the position depends on is not
// known, the row gets no stepper rather than a wrong one.
import type { ManuscriptListItem, OverviewGroupOut, RubricListItem } from "../api/types";
import { buildProcessSteps, type ProcessFacts, type ProcessStep } from "../domain/processSteps";

/** The Panel step's facts for one finished check, read from the panel
 * overview. Null: the group has no panelists. Undefined: not known (the
 * overview is not loaded, or it does not list this check). */
export function panelFactsForCheck(groups: readonly OverviewGroupOut[] | undefined, checkRunId: number | null): ProcessFacts["panel"] {
  if (!groups || checkRunId === null) return undefined;
  const group = groups.find((item) => item.latest_check?.check_run_id === checkRunId);
  if (!group) return undefined;
  const active = group.panelists.filter((member) => !member.deactivated_at);
  if (active.length === 0) return null;
  const onPanel = new Set(active.map((member) => member.panelist_id));
  const submitted = (group.latest_check?.sheets ?? [])
    .filter((sheet) => sheet.state === "submitted" && onPanel.has(sheet.panelist_id)).length;
  const chair = group.panelists.some((member) => (member.is_chair || member.panelist_id === group.chair_id) && !member.deactivated_at);
  return { assigned: active.length, submitted, href: `/panel/checks/${checkRunId}`, chair };
}

function manuscriptState(row: ManuscriptListItem): ProcessFacts["manuscript"]["state"] {
  if (row.ingest_status === "failed") return "failed";
  if (row.ingest_status === "pending" || row.ingest_status === "processing") return "preparing";
  return "ready";
}

/**
 * The six steps for one row, or null when the position cannot be told
 * honestly: the check is finished, but whether a panel is scoring this
 * manuscript is not known.
 */
export function queueSteps(row: ManuscriptListItem, known: { rubricConfirmed: boolean; panel: ProcessFacts["panel"] }): ProcessStep[] | null {
  const checkDone = row.latest_check_run_status === "done";
  // Once the check is done the place depends on the panel; a recorded result
  // settles it without knowing the panel.
  if (checkDone && known.panel === undefined && !row.latest_decision) return null;
  return buildProcessSteps({
    rubric: { confirmed: known.rubricConfirmed || row.latest_check_run_status !== null },
    manuscript: { state: manuscriptState(row) },
    check: { status: row.latest_check_run_status },
    review: {},
    panel: checkDone ? known.panel : undefined,
    result: { decision: checkDone ? row.latest_decision : null },
  });
}

/** Names of the rubrics the row's finished check applied, in the order the
 * server lists them. A rubric whose name is not known is left out, never
 * shown as a number. */
export function appliedRubricNames(row: ManuscriptListItem, families: readonly RubricListItem[] | undefined): string[] {
  const ids = row.latest_done_rubric_family_ids ?? (row.latest_done_rubric_family_id ? [row.latest_done_rubric_family_id] : []);
  const titles = new Map((families ?? []).map((family) => [family.rubric_family_id, family.title]));
  return ids.flatMap((id) => {
    const title = titles.get(id);
    return title ? [title] : [];
  });
}
