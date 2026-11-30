// Screen 4w: the views of one manuscript's review are tabs (Criteria,
// Findings, Grades, Decision). Where the manuscript stands in the whole
// process is the stepper's job, in the page header.
import { useLayoutEffect, useRef } from "react";
import type { ReportOut } from "../api/types";
import { REPORT_STEPS, WORKSPACE_TABS_ID, type ReportStep } from "../report/reviewStep";
import { WORKSPACE_STEPS_MAX_PINNED_SHARE } from "../config/ui";
import { Button } from "../ui/Button";
import { Tabs, type TabItem } from "../ui/Tabs";
import { CriteriaProgressBar } from "../report/ReportVisuals";
import { criteriaProgress } from "../report/reportVisualData";

export interface WorkspaceStepCounts {
  pendingCriteria: number | undefined;
  openFindings: number | undefined;
  recordedGrades: number | undefined;
  instructorGrades: number | undefined;
  decision: ReportOut["decision"] | undefined;
}

// Counts are plain quantities (how many are left), not judgments, so they
// stay numbers. A count that is not known yet is left out, never shown as 0.
function tabItems(counts: WorkspaceStepCounts): TabItem<ReportStep>[] {
  const count: Record<ReportStep, { count?: number; countLabel?: string }> = {
    criteria: { count: counts.pendingCriteria, countLabel: "left" },
    findings: { count: counts.openFindings, countLabel: "open" },
    // Say how many grades are the instructor's own, so automatic grades are
    // not read as work already checked.
    grades: {
      count: counts.recordedGrades,
      countLabel: counts.recordedGrades === undefined ? undefined
        : `${counts.recordedGrades === 1 ? "grade" : "grades"}, ${counts.instructorGrades ?? 0} yours`,
    },
    decision: {},
  };
  return REPORT_STEPS.map((step) => ({ id: step.id, label: step.tab, ...count[step.id] }));
}

type WorkspaceTab = ReportStep | "comments";

export function WorkspaceStepNavigation({ current, counts, onSelect, comments }: {
  current: ReportStep | null;
  counts: WorkspaceStepCounts;
  onSelect: (step: ReportStep) => void;
  // Comments on the paper: set apart at the end of the bar, not a step.
  comments?: { count: number | undefined; selected: boolean; onSelect: () => void };
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Publish the pinned height to the scrolling pane so focus and scrolling
  // never leave a target hidden underneath the tab bar.
  useLayoutEffect(() => {
    const nav = ref.current;
    const pane = nav?.parentElement;
    if (!nav || !pane) return;
    const measure = () => {
      const height = nav.getBoundingClientRect().height;
      const pinned = pane.clientHeight > 0 && height <= pane.clientHeight * WORKSPACE_STEPS_MAX_PINNED_SHARE;
      nav.dataset.pinned = String(pinned);
      pane.style.setProperty("--signal-workspace-steps-height", pinned ? `${height}px` : "0px");
    };
    measure();
    const observer = new ResizeObserver(measure); observer.observe(nav); observer.observe(pane);
    return () => { observer.disconnect(); pane.style.removeProperty("--signal-workspace-steps-height"); };
  }, []);
  return <div ref={ref} className="signal-workspace-tabs">
    {/* An address that names no view opens the first one that still needs
        the instructor; until that is known no tab is selected. */}
    <Tabs<WorkspaceTab>
      tabs={[...tabItems(counts), ...(comments ? [{ id: "comments" as const, label: "Comments", count: comments.count, countLabel: comments.count === 1 ? "comment" : "comments", end: true }] : [])]}
      value={comments?.selected ? "comments" : current ?? REPORT_STEPS[0].id}
      onChange={(next) => { if (next === "comments") comments?.onSelect(); else onSelect(next); }}
      label="Review"
      idPrefix={WORKSPACE_TABS_ID}
    />
  </div>;
}

/**
 * A slim strip under the tabs: how many criteria a person stands behind, how
 * many carry only a proposed grade and how many have none. It stays in view
 * on every list tab, so progress is seen without opening the Decision tab.
 */
export function WorkspaceProgress({ report }: { report: Pick<ReportOut, "results" | "pending_review_count" | "n_criteria_confirmed" | "n_criteria_proposed"> }) {
  if (report.results.length === 0) return null;
  return <div className="signal-rv-workspace-progress">
    <CriteriaProgressBar model={criteriaProgress(report)} label="Criteria" />
  </div>;
}

export function WorkspaceStepFooter({ current, onSelect }: { current: ReportStep; onSelect: (step: ReportStep) => void }) {
  const index = REPORT_STEPS.findIndex(item => item.id === current);
  const previous = index > 0 ? REPORT_STEPS[index - 1] : null;
  const next = index < REPORT_STEPS.length - 1 ? REPORT_STEPS[index + 1] : null;
  return <nav className="signal-workspace-step-footer" aria-label="Move between review views">
    {previous && <Button variant="secondary" onClick={() => onSelect(previous.id)}>Back: {previous.tab}</Button>}
    {next && <Button variant="primary" onClick={() => onSelect(next.id)}>Continue: {next.tab}</Button>}
  </nav>;
}
