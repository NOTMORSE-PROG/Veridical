// Screens 4h and 4w (D-043): where the instructor's decision panel used to
// be. Read only: who is on the group's panel and who has submitted, the chair
// and what the chair recorded, the system's band as a suggestion, and the one
// facilitation step that is next. Nothing here judges or records anything.
import type { ComparisonPanelistOut, ReportOut, SheetState } from "../api/types";
import { DECISION_LABEL, DECISION_TONE } from "../domain/decisionTone";
import { formatDateTime } from "../domain/localDate";
import { PANEL_STATUS_COPY, currentMembers, panelNextStep, reportResult, resultByline, type PanelStepId } from "../domain/panelStatus";
import { SHEET_STATE_WORD } from "../panel/panelWords";
import { usePanelComparison } from "../panel/usePanel";
import { ActionLink } from "../ui/ActionLink";
import { Panel } from "../ui/Panel";
import { ReadinessBand } from "../ui/ReadinessBand";
import { StatusChip, type StatusChipTone } from "../ui/StatusChip";
import type { SignalIconName } from "../ui/icons";
import { PanelProgressBar } from "./ReportVisuals";
import { panelProgress } from "./reportVisualData";

const SHEET_LOOK: Record<SheetState, { tone: StatusChipTone; icon: SignalIconName }> = {
  submitted: { tone: "success", icon: "check-circle" },
  draft: { tone: "info", icon: "pencil" },
  reopened: { tone: "warning", icon: "pencil" },
  not_started: { tone: "neutral", icon: "clock" },
};

const STEP_LOOK: Record<PanelStepId, { tone: StatusChipTone; icon: SignalIconName }> = {
  assign_panel: { tone: "warning", icon: "panel" },
  name_chair: { tone: "warning", icon: "panel" },
  waiting_sheets: { tone: "info", icon: "clock" },
  waiting_chair: { tone: "info", icon: "clock" },
  result_recorded: { tone: "success", icon: "check-circle" },
};

function MemberChip({ member }: { member: ComparisonPanelistOut }) {
  const look = SHEET_LOOK[member.state];
  return <li>
    <StatusChip tone={look.tone} icon={look.icon}>
      {member.display_name}{member.is_chair ? ` (${PANEL_STATUS_COPY.chairMark})` : ""}: {SHEET_STATE_WORD[member.state].toLowerCase()}
    </StatusChip>
  </li>;
}

/** The decision panel's replacement. The report and the review workspace both
 * show this same read-only panel. */
export function PanelStatusPanel({ report, headingLevel = 2, showBand = true }: { report: ReportOut; headingLevel?: 2 | 3; showBand?: boolean }) {
  const comparison = usePanelComparison(report.check_run_id);
  const result = reportResult(report);
  const assigned = report.panel_assigned ?? report.panel_summary?.assigned ?? 0;
  const submitted = report.panel_submitted ?? report.panel_summary?.submitted ?? 0;
  const members = currentMembers(comparison.data?.panelists);
  // The chair is known only once the panel has been read; until then no claim is made about it.
  const chair = comparison.data ? comparison.data.chair ?? null : undefined;
  const step = panelNextStep({ assigned, submitted, chair, recorded: Boolean(result), checkRunId: report.check_run_id });
  const look = STEP_LOOK[step.id];
  const progress = report.panel_summary ? panelProgress(report.panel_summary) : null;
  return (
    <Panel id="final-decision" title={PANEL_STATUS_COPY.title} headingLevel={headingLevel} headingId="decision-heading" headingFocusable flow="copy" className="signal-decision-gate signal-panel-status"
      count={result ? <StatusChip tone={DECISION_TONE[result.decision]}>{DECISION_LABEL[result.decision]}</StatusChip> : undefined}>
      {!result && <p className="signal-field-hint">{PANEL_STATUS_COPY.intro}</p>}

      {/* The next step is one chip and, when the instructor has something to do, one link. */}
      <div className="signal-panel-status__next">
        {step.id !== "result_recorded" && <StatusChip tone={look.tone} icon={look.icon}>{step.label}</StatusChip>}
        {step.detail && <span className="signal-field-hint">{step.detail}</span>}
        {step.to && <ActionLink to={step.to} variant="secondary">{step.id === "waiting_sheets" ? PANEL_STATUS_COPY.openComparison : PANEL_STATUS_COPY.openPanelPage}</ActionLink>}
      </div>

      {assigned > 0 && <section aria-label={PANEL_STATUS_COPY.panelHeading} className="signal-panel-status__group">
        {members.length > 0 ? <ul className="signal-chip-list">{members.map(member => <MemberChip key={member.sheet_id ?? member.panelist_id ?? member.display_name} member={member} />)}</ul>
          : progress && <div className="signal-rv-panel-progress"><p className="signal-rv-panel-progress__count"><strong>{progress.spoken}</strong></p><PanelProgressBar model={progress} /></div>}
      </section>}

      {result && <section aria-label={PANEL_STATUS_COPY.resultHeading} className="signal-decision-record">
        <p>{resultByline(result)}{result.recorded_at ? ` on ${formatDateTime(result.recorded_at)}` : ""}.</p>
        {result.missing_sheets !== null && result.recorded_by_role === "panel_chair" && <p><strong>{PANEL_STATUS_COPY.missingHeading}:</strong> {result.missing_sheets.length > 0 ? result.missing_sheets.join(", ") : PANEL_STATUS_COPY.noneMissing}</p>}
        {result.recorded_by_role === "instructor" && <p className="signal-field-hint">{PANEL_STATUS_COPY.legacyBasis}</p>}
        {result.note && <blockquote><strong>{result.recorded_by_role === "panel_chair" ? PANEL_STATUS_COPY.recordedNoteHeading : PANEL_STATUS_COPY.earlierNoteHeading}</strong><span>{result.note}</span></blockquote>}
        <div className="signal-control-cluster"><ActionLink to={`/panel/checks/${report.check_run_id}`} variant="quiet">{PANEL_STATUS_COPY.openComparison}</ActionLink></div>
      </section>}

      {showBand && <section aria-label={PANEL_STATUS_COPY.suggestionHeading} className="signal-panel-status__suggestion">
        <p className="signal-section-kicker">{PANEL_STATUS_COPY.suggestionHeading}</p>
        <ReadinessBand status={report.status} />
        <p className="signal-field-hint">{report.system_reading_note ?? PANEL_STATUS_COPY.suggestionFallback}</p>
      </section>}
    </Panel>
  );
}
