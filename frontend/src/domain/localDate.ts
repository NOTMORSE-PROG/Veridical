// One way to print a date and one way to print a date with its time, on every
// signed-in screen. Both use the instructor's browser locale and timezone.
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
// The activity log orders events that happen within the same minute.
const DATE_TIME_SECONDS = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

function parse(value: string | number | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Nov 27, 2026". An unreadable value is shown as it was given. */
export function formatDate(value: string | number | Date): string {
  const date = parse(value);
  return date ? DATE.format(date) : String(value);
}

/** "Nov 27, 2026, 9:10 AM"; with `seconds`, "Nov 27, 2026, 9:10:20 AM". */
export function formatDateTime(value: string | number | Date, options: { seconds?: boolean } = {}): string {
  const date = parse(value);
  if (!date) return String(value);
  return (options.seconds ? DATE_TIME_SECONDS : DATE_TIME).format(date);
}

/** Calendar dates use the instructor's browser locale and timezone. */
export function localDate(value: string): string {
  return formatDate(value);
}
