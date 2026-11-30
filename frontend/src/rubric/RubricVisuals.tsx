// A rubric shown instead of described (V-108): its kind as a chip, its
// levels as steps, its pass mark as a tick on the scale of 100, its criteria
// as a paper and presentation split. The numbers are the rubric's own points
// (D-038) and are always written beside the picture.
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Criterion, Rubric, RubricKind } from "../api/types";
import { IconChip, LevelSteps, PassMarkTrack, SplitBar } from "../ui/SetupVisuals";
import { hasLevelledPaperCriterion } from "./levelRules";
import { KIND_LABEL, passMarkLabel, taggedCount } from "./rubricFacts";
import { criteriaSplitParts, rubricScale, scaleText } from "./rubricScale";

export const NO_LEVELS_CHIP = "No levels yet";
export const ADD_LEVELS_ACTION = "Add levels";

export function KindChip({ kind }: { kind: RubricKind | undefined }) {
  const value = kind ?? "general";
  return <IconChip icon={value === "student_outcome" ? "target" : "rubric"}>{KIND_LABEL[value]}</IconChip>;
}

export type VersionStateWord = "Active" | "Draft" | "Superseded";

/** A version's state as an icon and a word: a check for the one new checks
 * use, a pencil for one still being prepared, a dash for one replaced. */
export function VersionStateChip({ state }: { state: VersionStateWord }) {
  if (state === "Active") return <IconChip icon="check" tone="success">Active</IconChip>;
  if (state === "Draft") return <IconChip icon="pencil" tone="info">Draft</IconChip>;
  return <IconChip icon="minus">Superseded</IconChip>;
}

/** The rubric's scale as steps, or a plain chip and the way to add levels
 * when it has none. */
export function RubricScaleVisual({ rubricId, criteria, size = "sm", link = true }: {
  rubricId: number;
  criteria: readonly Criterion[];
  size?: "sm" | "md";
  // Left out where the card is itself a control, such as a picker choice.
  link?: boolean;
}) {
  const scale = rubricScale(criteria);
  if (!scale || !hasLevelledPaperCriterion(criteria)) {
    return (
      <span className="signal-vis-inline">
        <IconChip icon="warning" tone="warning" label="No levels yet, so this rubric shows no points or pass mark">{NO_LEVELS_CHIP}</IconChip>
        {link && <Link className="signal-text-link" to={`/rubric/${rubricId}/review`} aria-label="Add levels on the criteria screen">{ADD_LEVELS_ACTION}</Link>}
      </span>
    );
  }
  return (
    <span className="signal-vis-scale">
      <LevelSteps levels={scale.levels} label={scaleText(scale)} size={size} />
      {!scale.shared && <span className="signal-vis-note">Scale of the first criterion; others differ</span>}
    </span>
  );
}

function pluralCriteria(count: number): string {
  return `${count} ${count === 1 ? "criterion" : "criteria"}`;
}

/** The compact set of pictures a rubric card carries: scale, pass mark,
 * criteria split and outcome tags. */
export function RubricCardVisuals({ rubric, lead, link = true }: { rubric: Rubric; lead?: ReactNode; link?: boolean }) {
  const tagged = taggedCount(rubric.criteria);
  return (
    <span className="signal-vis-rubric-facts">
      {lead}
      <RubricScaleVisual rubricId={rubric.id} criteria={rubric.criteria} link={link} />
      {rubric.effective_pass_mark !== undefined
        ? <PassMarkTrack size="sm" passMark={rubric.effective_pass_mark} text={passMarkLabel(rubric)} />
        : <span className="signal-vis-note">{passMarkLabel(rubric)}</span>}
      <span className="signal-vis-inline">
        <SplitBar parts={criteriaSplitParts(rubric.criteria)} label={`${pluralCriteria(rubric.criteria.length)} by scope`} />
        <IconChip icon="tag" label={`${tagged} of ${rubric.criteria.length} criteria tagged with an outcome`}>{tagged} of {rubric.criteria.length} tagged</IconChip>
      </span>
    </span>
  );
}

/** The same pictures at reading size, one titled tile each, for the detail
 * pane of the selected rubric. */
export function RubricSummaryTiles({ rubric }: { rubric: Rubric }) {
  const tagged = taggedCount(rubric.criteria);
  return (
    <div className="signal-vis-tiles">
      <div className="signal-vis-tile signal-vis-tile--wide">
        <p className="signal-vis-tile__label">Points scale</p>
        <RubricScaleVisual rubricId={rubric.id} criteria={rubric.criteria} size="md" />
      </div>
      <div className="signal-vis-tile">
        <p className="signal-vis-tile__label">Pass mark</p>
        {rubric.effective_pass_mark !== undefined
          ? <PassMarkTrack passMark={rubric.effective_pass_mark} text={passMarkLabel(rubric)} />
          : <span className="signal-vis-note">{passMarkLabel(rubric)}</span>}
      </div>
      <div className="signal-vis-tile">
        <p className="signal-vis-tile__label">Criteria</p>
        <SplitBar parts={criteriaSplitParts(rubric.criteria)} label={`${pluralCriteria(rubric.criteria.length)} by scope`} />
        <IconChip icon="tag" label={`${tagged} of ${rubric.criteria.length} criteria tagged with an outcome`}>{tagged} of {rubric.criteria.length} criteria tagged</IconChip>
      </div>
    </div>
  );
}
