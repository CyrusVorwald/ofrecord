/**
 * Calendar days as a deadline counted from a fact reads them (docs/process-definition.md,
 * Deadlines). A day is `YYYY-MM-DD` at midnight UTC; months add as java.time's `plusMonths` and
 * PostgreSQL's `date + interval '6 months'` do, keeping the day of the month or clamping to the
 * month's last day when it has fewer.
 */

export const DAY_MS = 86_400_000;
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

/** `day` plus `months`, clamped to the month's last day, then plus `days`. */
export function addCalendar(day: Date, months: number, days: number): Date {
  const year = day.getUTCFullYear();
  const month = day.getUTCMonth() + months;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day.getUTCDate(), last) + days));
}
