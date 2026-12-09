// V-108: the small visuals of the readiness report and the review workspace.
// Instructors look before they read, so the same facts the report used to
// spell out in sentences are drawn here: points against a pass mark, levels
// as steps, criteria as one bar. Every drawing is decorative for assistive
// technology and sits beside the words and numbers that say the same thing.
// Readiness itself is never drawn as a quantity; it stays a named band.
import type { ReactNode } from "react";
import type { ReadinessStatus } from "../api/types";
import { cx } from "../ui/cx";
import { SeriesFill } from "../ui/charts/ChartMarks";
import { BandGlyph, StackedBar } from "../ui/charts";
import { ReadinessBand } from "../ui/ReadinessBand";
import { StatusChip, type StatusChipTone } from "../ui/StatusChip";
import { SignalIcon, type SignalIconName } from "../ui/icons";
import {
  CRITERION_STATE_LABEL,
  type CriteriaProgressModel,
  type CriterionState,
  type LevelStepsModel,
  type PanelProgressModel,
  type PointsBarModel,
} from "./reportVisualData";

export type ReportIconName =
  | "agreement" | "citation" | "statistics" | "originality"
  | "approve" | "return" | "reject" | "quote" | "points" | "limits";

// Same grid and stroke as the shared icon set, so the two sit together.
const ICON_PATHS: Record<ReportIconName, ReactNode> = {
  // Two statements that should say the same thing.
  agreement: <><path d="M4 7.5h9M4 12h6" /><path d="M11 16.5h9M14 12h6" /><path d="m15.5 5 2.5 2.5L15.5 10" /><path d="M8.5 14 6 16.5 8.5 19" /></>,
  // An opening quotation mark with a reference line.
  citation: <><path d="M5 11.5c0-3 1.5-5 4-5.5M5 11.5h4v4H5z" /><path d="M13 11.5c0-3 1.5-5 4-5.5M13 11.5h4v4h-4z" /><path d="M5 19.5h14" /></>,
  statistics: <><path d="M4.5 19.5h15" /><path d="M7.5 19.5v-6M12 19.5V6.5M16.5 19.5v-9" /></>,
  // Two overlapping pages.
  originality: <><rect x="4.5" y="7.5" width="10" height="12" rx="1" /><path d="M9.5 7.5v-3h10v12h-5" /></>,
  approve: <><circle cx="12" cy="12" r="8.5" /><path d="m8.25 12.5 2.5 2.5 5-5.5" /></>,
  return: <><path d="M8.5 5.5 4.5 9.5l4 4" /><path d="M4.5 9.5h9a6 6 0 0 1 0 12H9.5" /></>,
  reject: <><circle cx="12" cy="12" r="8.5" /><path d="m9 9 6 6M15 9l-6 6" /></>,
  quote: <><path d="M5 5.5h14v10H11l-4 3.5v-3.5H5z" /><path d="M8.5 9.5h7M8.5 12h4" /></>,
  points: <><path d="M4.5 12h15" /><path d="M14.5 7v10" /><path d="M4.5 9.5v5M19.5 9.5v5" /></>,
  limits: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17" /><path d="M12 8h6.5M12 12h8.5M12 16h6.5" /></>,
};

/** Decorative, like every icon here: the words beside it carry the meaning. */
export function ReportIcon({ name, size = 20 }: { name: ReportIconName; size?: 16 | 20 | 24 }) {
  return (
    <svg aria-hidden="true" focusable="false" className="signal-icon" viewBox="0 0 24 24" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name]}
    </svg>
  );
}

/**
 * The readiness band at headline size: the band's own icon, its tint and its
 * name. A named band, never a number, and never brand yellow.
 */
export function ReadinessBandLarge({ status }: { status: ReadinessStatus }) {
  return (
    <span className={`signal-rv-band signal-rv-band--${status.replaceAll("_", "-")}`}>
      <BandGlyph band={status} />
      <ReadinessBand status={status} />
    </span>
  );
}

// The track sits in the middle band of the drawing so the pass-mark tick can
// reach above and below it.
const TRACK = { y: "25%", height: "50%" } as const;

/**
 * Points achieved against points possible, with a tick at the pass mark.
 * Recorded points are solid; suggested points are a pale outlined tint, so a bar nobody
 * confirmed never looks final. The numbers are printed beside it by the
 * caller, so the drawing is hidden from assistive technology.
 */
export function PointsBar({ model, slim = false, className }: { model: PointsBarModel; slim?: boolean; className?: string }) {
  return (
    <svg className={cx("signal-rv-points-bar", slim && "signal-rv-points-bar--slim", className)} aria-hidden="true" focusable="false"
      data-basis={model.basis} data-testid="points-bar">
      <rect className="signal-rv-points-bar__track" x="0" y={TRACK.y} width="100%" height={TRACK.height} />
      {model.basis === "recorded"
        ? <rect className="signal-rv-points-bar__fill" data-part="fill" x="0" y={TRACK.y} width={model.fill} height={TRACK.height} />
        : <svg data-part="fill" x="0" y={TRACK.y} width={model.fill} height={TRACK.height}><SeriesFill series="c" /></svg>}
      {model.tick && <line className="signal-rv-points-bar__tick" data-part="tick" x1={model.tick} x2={model.tick} y1="0" y2="100%" />}
    </svg>
  );
}

/** The key for a points bar: what the fill and the tick stand for, in words. */
export function PointsBarKey({ points, passMark, basis }: { points: string; passMark?: string; basis: PointsBarModel["basis"] }) {
  return (
    <span className="signal-rv-points-key">
      <span className="signal-rv-points-key__item signal-rv-points-key__item--points">
        <svg className="signal-rv-points-key__swatch" aria-hidden="true" focusable="false"><SeriesFill series={basis === "recorded" ? "a" : "c"} /></svg>
        {points}
      </span>
      {passMark && (
        <span className="signal-rv-points-key__item">
          <svg className="signal-rv-points-key__tick" aria-hidden="true" focusable="false"><line x1="50%" x2="50%" y1="0" y2="100%" /></svg>
          {passMark}
        </span>
      )}
    </span>
  );
}

export const NO_LEVEL_CHIP = "No level yet";

/**
 * A criterion's level in a list row as one chip: the level's name and its
 * position ("Proficient, 3 of 4 points"), or "No level yet". The level name is
 * printed exactly as the rubric gives it. The full scale is drawn only in the
 * opened criterion, by LevelSteps.
 */
export function LevelChip({ model }: { model: LevelStepsModel | null }) {
  return <StatusChip tone="neutral" icon="gauge" className="signal-rv-level-chip">{model ? model.label : NO_LEVEL_CHIP}</StatusChip>;
}

/**
 * A level drawn as steps, for the opened criterion. With names it is the
 * rubric's own scale, wrapping onto more rows rather than clipping a name;
 * without, one step is one point. A proposed level is a pale outlined tint
 * and a recorded one solid. The label says the same thing in words.
 */
export function LevelSteps({ model, basis, label = "visible", className }: {
  model: LevelStepsModel;
  basis: "recorded" | "proposed" | "none";
  // "sr" keeps the words for assistive technology only; "none" is for a
  // place where the level and points are already written beside the steps.
  label?: "visible" | "sr" | "none";
  className?: string;
}) {
  const named = model.steps.some((step) => step.name);
  return (
    <span className={cx("signal-rv-steps", named && "signal-rv-steps--named", className)} data-basis={basis}>
      {model.steps.length > 0 && (
        <span className="signal-rv-steps__track" aria-hidden="true">
          {model.steps.map((step, index) => (
            <span key={index} className="signal-rv-steps__step" data-reached={step.reached ? "true" : undefined} data-current={step.current ? "true" : undefined}>
              <i />
              {step.name && <span className="signal-rv-steps__name">{step.name}</span>}
            </span>
          ))}
        </span>
      )}
      {label !== "none" && <span className={label === "visible" ? "signal-rv-steps__label" : "signal-visually-hidden"}>{model.label}</span>}
    </span>
  );
}

const STATE_CHIP: Record<CriterionState, { tone: StatusChipTone; icon: SignalIconName }> = {
  confirmed: { tone: "success", icon: "check-circle" },
  proposed: { tone: "neutral", icon: "info" },
  waiting: { tone: "info", icon: "clock" },
  not_assessed: { tone: "neutral", icon: "minus" },
};

/** Where a criterion stands: a word and a shape, never colour alone. */
export function CriterionStateChip({ state, children }: { state: CriterionState; children?: ReactNode }) {
  const chip = STATE_CHIP[state];
  return <StatusChip tone={chip.tone} icon={chip.icon} className={`signal-rv-state signal-rv-state--${state.replace("_", "-")}`}>{children ?? CRITERION_STATE_LABEL[state]}</StatusChip>;
}

/** How many passages were quoted for a criterion: a count with its icon. */
export function EvidenceCount({ count }: { count: number }) {
  const text = count === 0 ? "No quoted passage" : `${count} quoted ${count === 1 ? "passage" : "passages"}`;
  return (
    <span className="signal-rv-evidence-count" data-empty={count === 0 ? "true" : undefined}>
      <ReportIcon name="quote" size={16} />
      <span>{text}</span>
    </span>
  );
}

/** Which rubric a criterion belongs to, when the check applied several. */
export function RubricNameChip({ name }: { name: string }) {
  return <span className="signal-rv-rubric-chip signal-result-card__rubric">{name}</span>;
}

const CRITERIA_SERIES = { confirmed: "a", proposed: "c", ungraded: "b" } as const;

/** Confirmed, proposed and not graded as one bar, with the counts under it. */
export function CriteriaProgressBar({ model, label, className }: {
  model: CriteriaProgressModel;
  // Names the bar where no heading above it already does.
  label?: string;
  className?: string;
}) {
  return (
    <div className={cx("signal-rv-progress", className)}>
      <p className="signal-visually-hidden">{model.spoken}</p>
      <StackedBar
        label={label}
        segments={model.segments.map((segment) => ({ label: segment.label, value: segment.value, series: CRITERIA_SERIES[segment.id] }))}
        formatValue={(value) => String(value)}
      />
    </div>
  );
}

// The same pattern for each state as the Panel page's sheet bars, so a
// started sheet never looks like an unstarted one on the other screen.
const PANEL_SERIES = { submitted: "a", draft: "b", not_started: "c" } as const;

/** Score sheets submitted, started and not started, as one bar. */
export function PanelProgressBar({ model, className }: { model: PanelProgressModel; className?: string }) {
  return (
    <div className={cx("signal-rv-progress", className)}>
      <StackedBar
        segments={model.segments.map((segment) => ({ label: segment.label, value: segment.value, series: PANEL_SERIES[segment.id] }))}
        formatValue={(value) => String(value)}
      />
    </div>
  );
}

export type CheckState = "done" | "attention" | "note";

const CHECK_MARK: Record<CheckState, { icon: SignalIconName; word: string }> = {
  done: { icon: "check-circle", word: "Clear" },
  attention: { icon: "warning", word: "Needs attention" },
  note: { icon: "info", word: "For your information" },
};

/** One line of a checklist: a tick or a warning, the fact, its count and where to act on it. */
export function ChecklistItem({ state, label, value, action }: { state: CheckState; label: string; value: ReactNode; action?: ReactNode }) {
  const mark = CHECK_MARK[state];
  return (
    <li className="signal-rv-check" data-state={state}>
      <span className="signal-rv-check__mark">
        <SignalIcon name={mark.icon} size={20} />
        <span className="signal-visually-hidden">{mark.word}: </span>
      </span>
      <span className="signal-rv-check__label">{label}</span>
      <span className="signal-rv-check__value">{value}</span>
      {action && <span className="signal-rv-check__action">{action}</span>}
    </li>
  );
}

export function Checklist({ label, children }: { label: string; children: ReactNode }) {
  return <ul className="signal-rv-checklist" aria-label={label}>{children}</ul>;
}

/** A labelled fact of the summary strip: a short label over its visual. */
export function SummaryFact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cx("signal-rv-fact", className)}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
