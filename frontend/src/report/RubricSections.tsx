// Screens 4h and 4w (V-108, D-038, D-040): each applied rubric's own points,
// rating and pass mark. These are the rubric's printed scale, never the
// readiness band, so they live in their own panels and carry no band colour.
// Points from automatic grades are labelled as suggested and are never shown
// as a final met or not met.
import type { CriterionResultOut, RubricSection } from "../api/types";
import { resultDisplay } from "../domain/resultDisplay";
import { ActionLink } from "../ui/ActionLink";
import { Panel } from "../ui/Panel";
import { StatusChip } from "../ui/StatusChip";
import { formatPoints, kindLabel, outOf100, passMarkText } from "../rubric/rubricFacts";
import { AiSuggestionDisclosure } from "./AiSuggestion";
import { workspaceStepPath } from "./reviewStep";
import { RUBRIC_POINTS_SEPARATION, panelSheetsText, rubricResult } from "./rubricResult";
import { PanelLevelsLine } from "./PanelLevelsLine";
import { CriterionStateChip, PointsBar, PointsBarKey } from "./ReportVisuals";
import { criterionState, rubricPoints, systemPoints } from "./reportVisualData";

function pointsLabel(section: RubricSection): string {
  if (section.panel_state !== undefined) return "Panel points";
  return section.rating_basis === "automatic" ? "Suggested points" : "Points";
}

// The panel's sheets can carry points the system's own grading has no scale
// for (presentation criteria), so the panel's scale counts when it is there.
function hasPointsScale(section: RubricSection): boolean {
  if (section.panel_state !== undefined) return (section.panel_max_points ?? section.max_points ?? 0) > 0;
  return systemPoints(section).value !== null && section.max_points !== null;
}

function roleLabel(section: RubricSection): string {
  return section.counts_toward_readiness ? "Counts toward readiness" : "Reported only";
}

function presentationLine(section: RubricSection): string | null {
  if (section.n_presentation_criteria === 0) return null;
  const count = section.n_presentation_criteria;
  const criteria = `${count} presentation ${count === 1 ? "criterion is" : "criteria are"} scored by the panel at the defense`;
  return section.pending_presentation_points > 0
    ? `${criteria}: ${formatPoints(section.pending_presentation_points)} points pending, not part of this rating.`
    : `${criteria}, not by VERIDICAL.`;
}

/** The labelled facts of one rubric, with its points bar. With the panel's
 * reading the points are the panel's; the system's own points follow, named
 * as its suggestion. */
export function ScoreSummary({ section }: { section: RubricSection }) {
  const result = rubricResult(section);
  const hasScale = hasPointsScale(section);
  const presentation = presentationLine(section);
  const points = rubricPoints(section);
  const byPanel = section.panel_state !== undefined;
  const panelMax = section.panel_max_points ?? section.max_points;
  const own = systemPoints(section);
  const shownPoints = byPanel ? section.panel_points : own.value;
  const shownMax = byPanel ? panelMax : section.max_points;
  const sheets = panelSheetsText(section);
  return (
    <div className="signal-score-summary">
      {hasScale && shownMax !== null && shownMax !== undefined ? (
        <dl className="signal-score-summary__facts">
          <div>
            <dt>{pointsLabel(section)}</dt>
            <dd className="signal-score-summary__score">{shownPoints === null || shownPoints === undefined ? "None yet" : `${formatPoints(shownPoints)} of ${formatPoints(shownMax)}`}{byPanel && sheets ? <span className="signal-field-hint"> {sheets}</span> : null}</dd>
          </div>
          {!byPanel && section.rating_percent !== null && (
            <div><dt>Rating</dt><dd>{outOf100(section.rating_percent)}</dd></div>
          )}
          <div><dt>Pass mark</dt><dd>{passMarkText(section.pass_mark, shownMax).replace(/^Pass mark: /, "")}</dd></div>
          <div><dt>Result</dt><dd><StatusChip icon={result.icon}>{result.long}</StatusChip></dd></div>
        </dl>
      ) : (
        <p>{result.long}</p>
      )}
      {/* The same points as a bar, with a tick where the pass mark falls. */}
      {points && <PointsBar model={points.bar} />}
      {byPanel && section.rating_basis_label && <p className="signal-field-hint">{section.rating_basis_label}.</p>}
      {byPanel && !section.rating_basis_label && (section.panel_assigned ?? 0) > 0 && <p className="signal-field-hint">{section.panel_sheets ?? 0} of {section.panel_assigned} panel members have submitted a sheet.</p>}
      {byPanel && own.value !== null && section.max_points !== null && <p className="signal-field-hint">{section.suggestion_label ?? "System's suggestion"}: {formatPoints(own.value)} of {formatPoints(section.max_points!)} points from its own grading. The panel's points above decide the result.</p>}
      {!byPanel && section.rating_basis_label && <p className="signal-field-hint">{section.rating_basis_label}.</p>}
      {!byPanel && hasScale && section.n_levelled > section.n_decided && section.rating_basis === "recorded" && (
        <p className="signal-field-hint">Points so far: {section.n_decided} of {section.n_levelled} levelled criteria have a recorded level.</p>
      )}
      {presentation && <p className="signal-field-hint">{presentation}</p>}
    </div>
  );
}

function SectionMarkers({ section }: { section: RubricSection }) {
  return (
    <span className="signal-rubric-section__markers">
      <StatusChip>{kindLabel(section.kind)}</StatusChip>
      <StatusChip icon={section.counts_toward_readiness ? "check" : "minus"}>{roleLabel(section)}</StatusChip>
      {section.needs_review && <StatusChip tone="warning">Rubric needs review</StatusChip>}
      {!section.is_current && <StatusChip tone="info">A newer version exists</StatusChip>}
    </span>
  );
}

/** One line per applied rubric, for the report summary and the Decision tab. */
export function RubricPointsPanel({ sections, headingLevel = 2 }: { sections: readonly RubricSection[]; headingLevel?: 2 | 3 }) {
  if (sections.length === 0) return null;
  return (
    <Panel title="Rubric points" headingLevel={headingLevel} headingId="rubric-points-heading" flow="copy" className="signal-rubric-points">
      <ul className="signal-rv-rubric-list">
        {sections.map((section) => {
          const result = rubricResult(section);
          const hasScale = hasPointsScale(section);
          const points = rubricPoints(section);
          return (
            <li key={section.position} className="signal-rv-rubric-row">
              <span className="signal-rv-rubric-row__head">
                <strong className="signal-rv-rubric-row__title">{section.title}</strong>
                <StatusChip icon={section.counts_toward_readiness ? "check" : "minus"}>{roleLabel(section)}</StatusChip>
                {hasScale
                  ? <StatusChip icon={result.icon} className="signal-rv-rubric-row__result">{result.short}</StatusChip>
                  : <StatusChip className="signal-rv-rubric-row__result">No points scale</StatusChip>}
              </span>
              {points && <>
                <PointsBar model={points.bar} />
                <PointsBarKey points={points.points} passMark={points.passMark} basis={points.bar.basis} />
              </>}
            </li>
          );
        })}
      </ul>
      <p className="signal-field-hint">{RUBRIC_POINTS_SEPARATION}</p>
    </Panel>
  );
}

function levelText(row: CriterionResultOut): string {
  if (row.outcome === "escalated") return "No system level";
  return resultDisplay(row).label;
}

function recordedBy(row: CriterionResultOut): string {
  if (row.level_label) return row.level_label;
  if (row.resolution) return "Recorded earlier by the instructor";
  if (row.outcome === "escalated") return "Not graded by the system";
  return "System suggestion";
}

function SectionCriteria({ section }: { section: RubricSection }) {
  if (section.criteria.length === 0) {
    return <p className="signal-field-hint">No paper criterion of this rubric has a recorded result in this check.</p>;
  }
  return (
    <div className="signal-points-table__scroll" role="region" aria-label={`Criteria of ${section.title}`} tabIndex={0}>
      <table className="signal-points-table">
        <caption className="signal-visually-hidden">Criteria of {section.title}</caption>
        <thead>
          <tr>
            <th scope="col">No.</th>
            <th scope="col">Criterion</th>
            <th scope="col">Level</th>
            <th scope="col">Points</th>
          </tr>
        </thead>
        <tbody>
          {section.criteria.map((row, index) => (
            <tr key={row.criterion_id}>
              <td>{index + 1}</td>
              <th scope="row" className="signal-points-table__criterion">
                <span>{row.text}</span>
                <CriterionStateChip state={criterionState(row)}>{recordedBy(row)}</CriterionStateChip>
                <PanelLevelsLine levels={row.panel_levels} />
                <AiSuggestionDisclosure suggestion={row.ai_suggestion} skippedReason={row.ai_suggestion_skipped_reason} level={row.level} criterionText={row.text} />
              </th>
              <td>
                <span className="signal-rv-level-cell">
                  <span>{levelText(row)}</span>
                  {/* A criterion still waiting may carry the level the system proposed. */}
                  {row.outcome === "escalated" && row.level?.name?.trim() && <span className="signal-field-hint">Proposed: {row.level.name}</span>}
                </span>
              </td>
              <td>{row.level ? `${formatPoints(row.level.points)} of ${formatPoints(row.level.max_points)}` : "No points"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One section per applied rubric, in the order the check applied them. */
export function RubricSectionList({ sections, checkRunId, readinessBasis }: {
  sections: readonly RubricSection[];
  checkRunId: number;
  readinessBasis?: string | null;
}) {
  if (sections.length === 0) {
    return <p className="signal-field-hint">This check was recorded before rubric sections existed. Its criterion records are under Criterion records.</p>;
  }
  return (
    <div className="signal-section-flow signal-rubric-sections">
      {readinessBasis && <p className="signal-field-hint">{readinessBasis}</p>}
      {sections.map((section) => (
        <Panel
          key={section.position}
          title={section.title}
          headingLevel={3}
          headingId={`rubric-section-${checkRunId}-${section.position}`}
          flow="group"
          className="signal-rubric-section"
          actions={<ActionLink variant="quiet" to={workspaceStepPath(checkRunId, "grades")} aria-label={`Open the criterion records: ${section.title}`}>Open criterion records</ActionLink>}
        >
          <SectionMarkers section={section} />
          <ScoreSummary section={section} />
          <SectionCriteria section={section} />
        </Panel>
      ))}
      <p className="signal-field-hint">{RUBRIC_POINTS_SEPARATION}</p>
    </div>
  );
}
