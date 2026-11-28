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

const PANEL_SCORES_COPY = {
  title: "Panel scores",
  intro: "The panel members' own scores on each rubric, presentation criteria included. They are kept apart from the readiness band and from your rubric points.",
  noSheet: "No score sheet submitted yet",
  noScale: "No points scale, so the panel has nothing to score",
  met: "Panel mean reaches the pass mark",
  below: "Panel mean is below the pass mark",
  waiting: "Stated once every panel member has submitted",
  compare: "Open the panel comparison",
} as const;

function progressLine(summary: PanelSummaryOut): string {
  return `${summary.submitted} of ${summary.assigned} score ${summary.assigned === 1 ? "sheet" : "sheets"} submitted`;
}

function result(section: PanelSummarySectionOut): { icon: SignalIconName; text: string } {
  if (section.meets_pass_mark_by_panel_mean === true) return { icon: "check-circle", text: PANEL_SCORES_COPY.met };
  if (section.meets_pass_mark_by_panel_mean === false) return { icon: "warning", text: PANEL_SCORES_COPY.below };
  return { icon: "clock", text: PANEL_SCORES_COPY.waiting };
}

/** Nothing when the group has no panel and no sheet exists for this check. */
export function PanelScoresPanel({ summary, checkRunId, headingLevel = 2 }: { summary: PanelSummaryOut | null | undefined; checkRunId: number; headingLevel?: 2 | 3 }) {
  if (!summary) return null;
  return (
    <Panel title={PANEL_SCORES_COPY.title} headingLevel={headingLevel} headingId="panel-scores-heading" flow="copy" className="signal-rubric-points">
      <p className="signal-field-hint">{PANEL_SCORES_COPY.intro}</p>
      <p><strong>{progressLine(summary)}</strong></p>
      <ul className="signal-rubric-points__list">
        {summary.sections.map((section) => {
          const outcome = result(section);
          // A rubric without levels has no points for the panel to give.
          if (section.max_points <= 0) {
            return (
              <li key={section.position} className="signal-rubric-points__row">
                <span className="signal-rubric-points__title"><strong>{section.title || `Rubric ${section.position + 1}`}</strong></span>
                <span className="signal-rubric-points__value">{PANEL_SCORES_COPY.noScale}</span>
              </li>
            );
          }
          return (
            <li key={section.position} className="signal-rubric-points__row">
              <span className="signal-rubric-points__title">
                <strong>{section.title || `Rubric ${section.position + 1}`}</strong>
              </span>
              <span className="signal-rubric-points__value">
                {section.panel_mean_points === null
                  ? PANEL_SCORES_COPY.noSheet
                  : `Panel mean ${formatPoints(section.panel_mean_points)} of ${formatPoints(section.max_points)} points`}
              </span>
              <span>{passMarkText(section.pass_mark, section.max_points)}</span>
              {section.panel_mean_points !== null && <StatusChip icon={outcome.icon}>{outcome.text}</StatusChip>}
            </li>
          );
        })}
      </ul>
      <ActionLink to={`/panel/checks/${checkRunId}`} variant="secondary">{PANEL_SCORES_COPY.compare}</ActionLink>
    </Panel>
  );
}
