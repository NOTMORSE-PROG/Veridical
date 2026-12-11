// Screens 4h and 4w (V-108, V-103, D-038, D-039): the panel members' own
// scores per rubric. Kept in a panel of its own, apart from the readiness
// band and from the instructor's rubric points: the panel grades beside the
// instructor and the system, and neither number feeds the other. Shown to
// the owning instructor only; the share link and the panelist's view never
// carry `panel_summary`.
import type { PanelSummaryOut, PanelSummarySectionOut } from "../api/types";
import { ActionLink } from "../ui/ActionLink";
import { Panel } from "../ui/Panel";
import { StatusChip } from "../ui/StatusChip";
import type { SignalIconName } from "../ui/icons";
import { formatPoints, passMarkText } from "../rubric/rubricFacts";
import { PanelProgressBar, PointsBar, PointsBarKey } from "./ReportVisuals";
import { panelProgress, pointsBar } from "./reportVisualData";

const PANEL_SCORES_COPY = {
  title: "Panel scores",
  intro: "The panel members' own scores per rubric, presentation criteria included, kept apart from the readiness band and from the system's own points.",
  noSheet: "No score sheet submitted yet",
  noScale: "No points scale, so the panel has nothing to score",
  met: "Panel mean reaches the pass mark",
  below: "Panel mean is below the pass mark",
  waiting: "Stated once every panel member has submitted",
  compare: "Open the panel comparison",
} as const;

function result(section: PanelSummarySectionOut): { icon: SignalIconName; text: string } {
  if (section.meets_pass_mark_by_panel_mean === true) return { icon: "check-circle", text: PANEL_SCORES_COPY.met };
  if (section.meets_pass_mark_by_panel_mean === false) return { icon: "warning", text: PANEL_SCORES_COPY.below };
  return { icon: "clock", text: PANEL_SCORES_COPY.waiting };
}

/** Nothing when the group has no panel and no sheet exists for this check. */
export function PanelScoresPanel({ summary, checkRunId, headingLevel = 2 }: { summary: PanelSummaryOut | null | undefined; checkRunId: number; headingLevel?: 2 | 3 }) {
  if (!summary) return null;
  const progress = panelProgress(summary);
  return (
    <Panel title={PANEL_SCORES_COPY.title} headingLevel={headingLevel} headingId="panel-scores-heading" flow="copy" className="signal-rubric-points"
      actions={<ActionLink to={`/panel/checks/${checkRunId}`} variant="quiet">{PANEL_SCORES_COPY.compare}</ActionLink>}>
      <p className="signal-field-hint">{PANEL_SCORES_COPY.intro}</p>
      {/* How many sheets are in: the bar and, beside it, the same count in words. */}
      <div className="signal-rv-panel-progress">
        <p className="signal-rv-panel-progress__count"><strong>{progress.spoken}</strong></p>
        <PanelProgressBar model={progress} />
      </div>
      <ul className="signal-rv-rubric-list">
        {summary.sections.map((section) => {
          const outcome = result(section);
          const title = section.title || `Rubric ${section.position + 1}`;
          // A rubric without levels has no points for the panel to give.
          if (section.max_points <= 0) {
            return (
              <li key={section.position} className="signal-rv-rubric-row">
                <span className="signal-rv-rubric-row__head">
                  <strong className="signal-rv-rubric-row__title">{title}</strong>
                  <StatusChip className="signal-rv-rubric-row__result">{PANEL_SCORES_COPY.noScale}</StatusChip>
                </span>
              </li>
            );
          }
          const passMark = passMarkText(section.pass_mark, section.max_points);
          return (
            <li key={section.position} className="signal-rv-rubric-row">
              <span className="signal-rv-rubric-row__head">
                <strong className="signal-rv-rubric-row__title">{title}</strong>
                {section.panel_mean_points !== null
                  ? <StatusChip icon={outcome.icon} className="signal-rv-rubric-row__result">{outcome.text}</StatusChip>
                  : <StatusChip icon="clock" className="signal-rv-rubric-row__result">{PANEL_SCORES_COPY.noSheet}</StatusChip>}
              </span>
              {/* The panel mean is the panel's own recorded number, so it is drawn solid. */}
              <PointsBar model={pointsBar(section.panel_mean_points ?? 0, section.max_points, section.pass_mark, "recorded")} />
              <PointsBarKey basis="recorded" passMark={passMark}
                points={section.panel_mean_points === null ? "No panel mean yet" : `Panel mean ${formatPoints(section.panel_mean_points)} of ${formatPoints(section.max_points)} points`} />
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
