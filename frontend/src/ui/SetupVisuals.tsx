// Small pictures for the set-up and list screens: a pass mark on its scale,
// a rubric's levels as steps, a split of counts, a person's initials. Each
// one draws something that is also written beside it in words, so the
// picture is hidden from assistive technology and nothing is learned from
// colour or position alone. Widths and heights are SVG attributes, never
// inline styles.
import type { ReactNode } from "react";
import { LegendSwatch, SeriesBlock } from "./charts/ChartMarks";
import { positiveTotal, shareWidth } from "./charts/chartMath";
import type { ChartSeries } from "./charts/types";
import { cx } from "./cx";
import { ascendingSteps, plainPoints, scalePosition, stepShare, type LevelStep } from "./setupVisualMath";
import type { StatusChipTone } from "./StatusChip";

export type { LevelStep };

export type SetupIconName =
  | "lock"
  | "upload"
  | "eye"
  | "file"
  | "refresh"
  | "plus"
  | "trash"
  | "link"
  | "arrow-up"
  | "arrow-down"
  | "presentation"
  | "paper"
  | "steps"
  | "tag"
  | "target"
  | "person-plus"
  | "person-off"
  | "pencil"
  | "check"
  | "clock"
  | "warning"
  | "minus"
  | "rubric"
  | "play"
  | "pause"
  | "power";

// Same drawing rules as the shell's icon set: a 24 unit box, 1.75 stroke,
// round joins, currentColor.
const ICON_PATHS: Record<SetupIconName, ReactNode> = {
  lock: <><rect x="5.5" y="10.5" width="13" height="9.5" rx="1.5" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  upload: <><path d="M12 15.5V4.5" /><path d="m7.5 8.5 4.5-4.5 4.5 4.5" /><path d="M4.5 15.5v4h15v-4" /></>,
  eye: <><path d="M2.75 12S6 5.75 12 5.75 21.25 12 21.25 12 18 18.25 12 18.25 2.75 12 2.75 12Z" /><circle cx="12" cy="12" r="2.75" /></>,
  file: <><path d="M6.5 3.5h8l4 4v13h-12z" /><path d="M14.5 3.5v4h4" /></>,
  refresh: <><path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5" /><path d="M19.5 4.75v3.5H16" /></>,
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  trash: <><path d="M4.5 7.5h15" /><path d="M9.5 7.5v-3h5v3" /><path d="m6.5 7.5 1 12.5h9l1-12.5" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></>,
  "arrow-up": <><path d="M12 19.5v-15" /><path d="m6 10.5 6-6 6 6" /></>,
  "arrow-down": <><path d="M12 4.5v15" /><path d="m6 13.5 6 6 6-6" /></>,
  presentation: <><rect x="3.5" y="4.5" width="17" height="11" rx="1" /><path d="M12 15.5v4M8 20h8" /></>,
  paper: <><path d="M6.5 3.5h8l4 4v13h-12z" /><path d="M14.5 3.5v4h4" /><path d="M9.5 12h6M9.5 15.5h6" /></>,
  steps: <path d="M3.5 19.5h5v-5h5v-5h5v-5" />,
  tag: <><path d="M3.5 12.5v-8h8l9 9-8 8z" /><path d="M8 8.5h.01" /></>,
  target: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><path d="M12 12h.01" /></>,
  "person-plus": <><circle cx="9.5" cy="8.5" r="3.25" /><path d="M3 19.5c.6-3.5 3-5.25 6.5-5.25s5.9 1.75 6.5 5.25" /><path d="M18.5 7v5M16 9.5h5" /></>,
  "person-off": <><circle cx="9.5" cy="8.5" r="3.25" /><path d="M3 19.5c.6-3.5 3-5.25 6.5-5.25s5.9 1.75 6.5 5.25" /><path d="M16 9.5h5" /></>,
  pencil: <><path d="m4.5 19.5 1-4 10-10 3 3-10 10z" /><path d="m13.5 7.5 3 3" /></>,
  check: <path d="m5.5 12.5 4.25 4.25L18.5 7.5" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  warning: <><path d="M12 3.5 21.5 20H2.5L12 3.5Z" /><path d="M12 9.5v5" /><path d="M12 17.25h.01" /></>,
  minus: <path d="M6.5 12h11" />,
  rubric: <><rect x="4.5" y="3.5" width="15" height="17" rx="1.5" /><path d="m7.75 8.5 1.25 1.25 2-2.25" /><path d="M13.5 8.75h3" /><path d="m7.75 14.25 1.25 1.25 2-2.25" /><path d="M13.5 14.5h3" /></>,
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" />,
  power: <><path d="M12 3.5v8" /><path d="M7 6.75a7.5 7.5 0 1 0 10 0" /></>,
};

/** A decorative icon; the control or chip that holds it carries the name. */
export function SetupIcon({ name, size = 16 }: { name: SetupIconName; size?: 14 | 16 | 20 | 24 }) {
  return (
    <svg aria-hidden="true" focusable="false" className="signal-icon" viewBox="0 0 24 24" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name]}
    </svg>
  );
}

/** A fact as an icon and a word, in the status chip's own shape. Not a
 * control. `label` gives assistive technology a fuller phrase than the
 * short visible word. */
export function IconChip({ icon, tone = "neutral", label, className, children }: {
  icon: SetupIconName;
  tone?: StatusChipTone;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className={cx("signal-status-chip", `signal-status-chip--${tone}`, "signal-vis-chip", className)}>
      <SetupIcon name={icon} />
      <span className="signal-status-chip__label" aria-hidden={label ? true : undefined}>{children}</span>
      {label && <span className="signal-visually-hidden">{label}</span>}
    </span>
  );
}

/**
 * A rubric's pass mark as a tick on a track from 0 to 100, with the points
 * reached drawn as a fill when they are known. `text` is the same fact in
 * the D-038 form ("Pass mark: 75 out of 100 (9 of 12 points)") and is what
 * a screen reader gets; the track itself is a picture of it.
 */
export function PassMarkTrack({ passMark, value, text, size = "md", provisional = false, className, endLabel = "100" }: {
  passMark: number;
  // The rating reached, on the same scale of 100. Left out for a bare pass mark.
  value?: number;
  text: ReactNode;
  size?: "sm" | "md";
  // A value that is not final yet (a mean of only some of the sheets): the
  // fill is drawn as a dashed outline, so it does not read as a settled bar.
  provisional?: boolean;
  className?: string;
  // The number at the right end. The rail is always drawn on a scale of 100; name the points when the rubric is out of fewer.
  endLabel?: ReactNode;
}) {
  return (
    <span className={cx("signal-vis-track", size === "sm" && "signal-vis-track--sm", provisional && "signal-vis-track--provisional", className)}>
      <span className="signal-vis-track__scale" aria-hidden="true">
        <span className="signal-vis-track__end">0</span>
        <svg className="signal-vis-track__svg" focusable="false">
          <rect className="signal-vis-track__rail" x="0" y="35%" width="100%" height="30%" rx="2" />
          {value !== undefined && value > 0 && (
            <rect className="signal-vis-track__fill" x="0" y="35%" width={scalePosition(value)} height="30%" rx="2" />
          )}
          <line className="signal-vis-track__tick" x1={scalePosition(passMark)} x2={scalePosition(passMark)} y1="0" y2="100%" />
        </svg>
        <span className="signal-vis-track__end">{endLabel}</span>
      </span>
      <span className="signal-vis-track__text">{text}</span>
    </span>
  );
}

/**
 * A scale as rising steps, lowest to highest: a bar per level, its points
 * under it and its name. The list is real text, so the bars are decoration.
 */
export function LevelSteps({ levels, label, size = "md", marks, className }: {
  levels: readonly LevelStep[];
  label: string;
  size?: "sm" | "md";
  // A short word under a level's name ("Suggested"), by level name.
  marks?: Readonly<Record<string, string>>;
  className?: string;
}) {
  const steps = ascendingSteps(levels);
  const top = steps.reduce((max, step) => Math.max(max, step.points), 0);
  if (steps.length === 0) return null;
  return (
    <ol className={cx("signal-vis-steps", size === "sm" && "signal-vis-steps--sm", className)} aria-label={label}>
      {steps.map((step) => {
        const share = stepShare(step.points, top);
        return (
          <li key={`${step.name}:${step.points}`} className="signal-vis-steps__step">
            <svg className="signal-vis-steps__bar" aria-hidden="true" focusable="false">
              <rect className="signal-vis-steps__rise" x="0" y={`${Number((100 - share).toFixed(2))}%`} width="100%" height={`${share}%`} rx="2" />
            </svg>
            <span className="signal-vis-steps__points">{plainPoints(step.points)}<span className="signal-visually-hidden"> {step.points === 1 ? "point" : "points"}: </span></span>
            <span className="signal-vis-steps__name">{step.name}</span>
            {marks?.[step.name] && <span className="signal-vis-steps__mark">{marks[step.name]}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export interface SplitPart {
  label: string;
  value: number;
  series: ChartSeries;
}

/**
 * A count split into two or three named parts: one slim bar, then each part
 * as its count and name beside the pattern that draws it. A zero part is
 * left out of the bar and kept in the words.
 */
export function SplitBar({ parts, label, className }: { parts: readonly SplitPart[]; label: string; className?: string }) {
  const total = positiveTotal(parts.map((part) => part.value));
  return (
    <span className={cx("signal-vis-split", className)} role="group" aria-label={label}>
      <span className="signal-vis-split__bar" aria-hidden="true">
        {total === 0
          ? <span className="signal-vis-split__empty" />
          : parts.map((part) => {
            const width = shareWidth(part.value, total);
            return width === null ? null : <SeriesBlock key={part.label} series={part.series} width={width} />;
          })}
      </span>
      <span className="signal-vis-split__legend">
        {parts.map((part) => (
          <span key={part.label} className="signal-vis-split__part">
            <LegendSwatch mark={{ kind: "series", series: part.series }} />
            <strong>{Math.max(0, part.value).toLocaleString()}</strong> {part.label}
          </span>
        ))}
      </span>
    </span>
  );
}

/** A person as their initials in a disc. The name is always printed or
 * spoken beside it; the disc alone names nobody. */
export function Avatar({ initials, className }: { initials: string; className?: string }) {
  return <span className={cx("signal-vis-avatar", className)} aria-hidden="true">{initials}</span>;
}

/** Several people as overlapping discs, then how many there are in words. */
export function AvatarRow({ people, label, limit = 4 }: {
  people: readonly { key: string | number; initials: string }[];
  // "3 panelists": the same fact for a reader who cannot see the discs.
  label: string;
  limit?: number;
}) {
  const shown = people.slice(0, limit);
  const more = people.length - shown.length;
  return (
    <span className="signal-vis-avatars">
      <span className="signal-vis-avatars__discs" aria-hidden="true">
        {shown.map((person) => <Avatar key={person.key} initials={person.initials} />)}
        {more > 0 && <span className="signal-vis-avatar signal-vis-avatar--more">+{more}</span>}
      </span>
      <span className="signal-vis-avatars__label">{label}</span>
    </span>
  );
}

export interface ToggleOption<Value extends string> {
  value: Value;
  // The short word drawn on the segment.
  label: string;
  // The full name a screen reader hears, when the short word is not enough.
  name?: string;
  icon?: SetupIconName;
}

/**
 * A choice between a few options drawn as joined segments. They are native
 * radio buttons, so arrow keys, form semantics and the checked state need no
 * script; the caller supplies the group's name through a fieldset or
 * `label`.
 */
export function SegmentToggle<Value extends string>({ name, options, value, onChange, label, disabled = false, describedBy, className }: {
  name: string;
  options: readonly ToggleOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  label?: string;
  disabled?: boolean;
  describedBy?: string;
  className?: string;
}) {
  return (
    <div className={cx("signal-vis-toggle", className)} role={label ? "radiogroup" : undefined} aria-label={label} aria-describedby={describedBy}>
      {options.map((option) => (
        <label key={option.value} className={cx("signal-vis-toggle__option", value === option.value && "is-checked")}>
          <input type="radio" name={name} value={option.value} checked={value === option.value} disabled={disabled}
            aria-label={option.name} onChange={() => onChange(option.value)} />
          {option.icon && <SetupIcon name={option.icon} />}
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}
