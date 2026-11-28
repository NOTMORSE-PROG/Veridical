// Screens 4h and 4w (V-108, D-038, D-040): each applied rubric's own points,
// rating and pass mark. These are the rubric's printed scale, never the
// readiness band, so they live in their own panels and carry no band colour.
// Points from automatic grades are labelled as suggested and are never shown
// as a final met or not met.
import type { CriterionResultOut, RubricSection } from "../api/types";
import { resultDisplay } from "../domain/resultDisplay";
import { ActionLink } from "../ui/ActionLink";
import { MeterBar } from "../ui/MeterBar";
import { Panel } from "../ui/Panel";
import { StatusChip } from "../ui/StatusChip";
import { formatPoints, kindLabel, outOf100, passMarkText } from "../rubric/rubricFacts";
import { AiSuggestionDisclosure } from "./AiSuggestion";
import { workspaceStepPath } from "./reviewStep";
import { RUBRIC_POINTS_SEPARATION, rubricResult } from "./rubricResult";

function pointsLabel(section: RubricSection): string {
  return section.rating_basis === "automatic" ? "Suggested points" : "Points";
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

/** The four labelled facts of one rubric, with its points bar. */
export function ScoreSummary({ section }: { section: RubricSection }) {
  const result = rubricResult(section);
  const hasScale = section.achieved_points !== null && section.max_points !== null;
  const presentation = presentationLine(section);
  return (
    <div className="signal-score-summary">
      {hasScale ? (
        <dl className="signal-score-summary__facts">
          <div>
            <dt>{pointsLabel(section)}</dt>
            <dd className="signal-score-summary__score">{formatPoints(section.achieved_points!)} of {formatPoints(section.max_points!)}</dd>
          </div>
          {section.rating_percent !== null && (
            <div><dt>Rating</dt><dd>{outOf100(section.rating_percent)}</dd></div>
          )}
          <div><dt>Pass mark</dt><dd>{passMarkText(section.pass_mark, section.max_points).replace(/^Pass mark: /, "")}</dd></div>
          <div><dt>Result</dt><dd><StatusChip icon={result.icon}>{result.long}</StatusChip></dd></div>
        </dl>
      ) : (
        <p>{result.long}</p>
      )}
      {hasScale && <MeterBar value={section.achieved_points!} max={section.max_points!} />}
      {section.rating_basis_label && <p className="signal-field-hint">{section.rating_basis_label}.</p>}
      {hasScale && section.n_levelled > section.n_decided && section.rating_basis === "recorded" && (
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
      <ul className="signal-rubric-points__list">
        {sections.map((section) => {
          const result = rubricResult(section);
          const hasScale = section.achieved_points !== null && section.max_points !== null;
          return (
            <li key={section.position} className="signal-rubric-points__row">
              <span className="signal-rubric-points__title">
                <strong>{section.title}</strong>
                <span className="signal-field-hint">{roleLabel(section)}</span>
              </span>
              <span className="signal-rubric-points__value">
                {hasScale
                  ? `${section.rating_basis === "automatic" ? "Suggested " : ""}${formatPoints(section.achieved_points!)} of ${formatPoints(section.max_points!)} points`
                  : "No points scale"}
              </span>
              {hasScale && <span>{passMarkText(section.pass_mark, section.max_points)}</span>}
              {hasScale && <StatusChip icon={result.icon}>{result.short}</StatusChip>}
            </li>
          );
        })}
      </ul>
      <p className="signal-field-hint">{RUBRIC_POINTS_SEPARATION}</p>
    </Panel>
  );
}

function levelText(row: CriterionResultOut): string {
  if (row.outcome === "escalated") return "Needs your judgment";
  return resultDisplay(row).label;
}

function recordedBy(row: CriterionResultOut): string {
  if (row.resolution) return "Recorded by: you";
  if (row.outcome === "escalated") return "Not recorded yet";
  return "Recorded by: automatic grading";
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
                <span className="signal-field-hint">{recordedBy(row)}</span>
                <AiSuggestionDisclosure suggestion={row.ai_suggestion} skippedReason={row.ai_suggestion_skipped_reason} level={row.level} criterionText={row.text} />
              </th>
              <td>{levelText(row)}</td>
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
          actions={<ActionLink variant="quiet" to={workspaceStepPath(checkRunId, "grades")} aria-label={`Change levels in review: ${section.title}`}>Change levels in review</ActionLink>}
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
