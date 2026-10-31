/**
 * Calendar days as a deadline counted from a fact reads them (docs/process-definition.md,
 * Deadlines), and as a `{ date }` literal compares. A day is `YYYY-MM-DD` at midnight UTC; months add as java.time's `plusMonths` and
 * PostgreSQL's `date + interval '6 months'` do, keeping the day of the month or clamping to the
 * month's last day when it has fewer.
 */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** `n` whole days of 24 hours after `day` (before it, negative). */
export const plusDays = (day: Date, n: number): Date => new Date(day.getTime() + n * DAY_MS);

/** The last day an exclusive end covers, a deadline's or a delegation's: the day of the instant before it. */
export const lastDay = (end: Date): Date => new Date(end.getTime() - 1);

/** Whether two instants, either perhaps absent, are the same. */
export const sameInstant = (x?: Date, y?: Date): boolean => x?.getTime() === y?.getTime();

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day a `date` fact holds, at midnight UTC; undefined for anything that is not a real day. */
export function parseDay(value: unknown): Date | undefined {
  const m = typeof value === "string" ? DAY.exec(value) : null;
  if (!m) return undefined;
  const month = Number(m[2]) - 1;
  const day = new Date(Date.UTC(Number(m[1]), month, Number(m[3])));
  // A day past the month's end rolls into the next month.
  return day.getUTCMonth() === month ? day : undefined;
}

/** A `{ date }` literal (docs/process-definition.md, Schema `Literal`). */
export const isDateLiteral = (value: unknown): value is { date: string } =>
  value !== null && typeof value === "object" && "date" in value;

/** The last day of the month `month` months into `year`, by its number. */
export const lastOf = (year: number, month: number): number =>
  (Date.UTC(year, month + 1, 1) - Date.UTC(year, month, 1)) / DAY_MS;

/**
 * `day` plus `months`, clamped to the month's last day, then plus `days`. With `monthEnd`, a day
 * that ends its month lands on the last day of the month it reaches, as Oracle's ADD_MONTHS does.
 */
export const addCalendar = (day: Date, months: number, days: number, monthEnd = false): Date =>
  new Date(
    calendarSum(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), months, days, monthEnd),
  );

/**
 * `addCalendar` from the day `date` of the month `month` months into `year`, as milliseconds at
 * midnight UTC: what a sweep over many days reads without making a Date for each.
 */
export function calendarSum(
  year: number,
  month: number,
  date: number,
  months: number,
  days: number,
  monthEnd = false,
): number {
  const last = lastOf(year, month + months);
  const ends = monthEnd && date === lastOf(year, month);
  return Date.UTC(year, month + months, (ends ? last : Math.min(date, last)) + days);
}

/**
 * The day a fact names, as milliseconds at its midnight UTC, by which a `{ date }` literal compares
 * (docs/process-definition.md, Applicability): a date fact's own day, or a timestamp fact's day in
 * UTC, one without an offset read as UTC.
 */
export function dayOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const day = parseDay(value.slice(0, 10));
  if (!day || value.length === 10) return day?.getTime();
  const zoned = /(Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`;
  const instant = value[10] === "T" ? Date.parse(zoned) : Number.NaN;
  return Number.isNaN(instant) ? undefined : Math.floor(instant / DAY_MS) * DAY_MS;
}
