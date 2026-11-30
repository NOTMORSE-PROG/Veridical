// The arithmetic behind the small set-up pictures, kept apart from the
// components so it can be tested on its own. Every result is an SVG
// attribute value: positions and sizes are shares of the picture, never
// pixels.

export interface LevelStep {
  name: string;
  points: number;
}

function clampScale(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
}

/** Where a mark falls on a scale of 0 to 100 ("75%"). A value outside the
 * scale sits at its nearest end. */
export function scalePosition(value: number): string {
  return `${Number(clampScale(value).toFixed(2))}%`;
}

/** Lowest first, however the rubric lists its levels. */
export function ascendingSteps(levels: readonly LevelStep[]): LevelStep[] {
  return [...levels].sort((a, b) => a.points - b.points);
}

// A level worth nothing still gets a sliver, so it reads as a step.
const SMALLEST_STEP = 8;

/** How tall a step is drawn, as a share of the top level's points (a number
 * from 8 to 100). */
export function stepShare(points: number, top: number): number {
  if (!(top > 0) || !Number.isFinite(points)) return SMALLEST_STEP;
  return Number(Math.min(100, Math.max(SMALLEST_STEP, (points / top) * 100)).toFixed(2));
}

/** Points as the rubric writes them: whole numbers stay whole. */
export function plainPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
}
