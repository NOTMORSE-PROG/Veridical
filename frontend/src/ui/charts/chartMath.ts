/**
 * A value's share of `whole` as an SVG width attribute ("42.5%"), or null
 * when there is nothing to draw. Negative and non-finite values count as
 * zero: a count can never be below nothing.
 */
export function shareWidth(value: number, whole: number): string | null {
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (safeValue === 0 || !(whole > 0)) return null;
  const percent = Math.min(100, (safeValue / whole) * 100);
  return `${Number(percent.toFixed(3))}%`;
}

/** Sum of the drawable (positive, finite) values. */
export function positiveTotal(values: readonly number[]): number {
  return values.reduce((sum, value) => (Number.isFinite(value) && value > 0 ? sum + value : sum), 0);
}
