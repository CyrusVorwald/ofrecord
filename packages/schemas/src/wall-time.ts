// Days, instants, and wall-clock time in a time zone, without zod, so the engine, the browser and
// the contracts read one rule: the engine's working calendar, the Delegate form's days at local
// midnight (wave 7, SA-6), the case query's days, and which days and instants Postgres holds.

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Whether a day or an instant falls in a year Postgres holds: from year 1, since ISO 8601's year 0
 * is refused ("date/time field value out of range").
 */
export const fromYearOne = (s: string): boolean => !s.startsWith("0000");

/**
 * Whether an RFC 3339 instant's offset is one Postgres reads: at most fifteen hours and fifty-nine
 * minutes either side of UTC, past which it refuses the value ("time zone displacement out of
 * range"). Every zone in use lies between -12:00 and +14:00.
 */
export const heldOffset = (s: string): boolean => {
  const hours = /[+-](\d{2}):\d{2}$/.exec(s)?.[1];
  return hours === undefined || Number(hours) <= 15;
};

/**
 * A calendar day `YYYY-MM-DD` that exists, from year 1: 2026-02-31 is no date, though JavaScript
 * rolls it on to 3 March.
 */
export const isDayText = (v: string): boolean =>
  ISO_DATE.test(v) && fromYearOne(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** An RFC 3339 instant with its offset that Postgres holds as a timestamptz: its day exists too. */
export const isInstantText = (v: string): boolean =>
  INSTANT.test(v) && isDayText(v.slice(0, 10)) && heldOffset(v) && !Number.isNaN(Date.parse(v));

const formatters = new Map<string, Intl.DateTimeFormat>();
/** A formatter of wall-clock parts in `timeZone`, or in UTC for a zone this runtime does not know. */
function wallClock(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    const options = {
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    } as const;
    try {
      f = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
    } catch {
      f = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
    }
    formatters.set(timeZone, f);
  }
  return f;
}

/** The wall-clock time `instant` shows in `timeZone`, as if it were UTC, in milliseconds. */
export function wallTime(instant: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    wallClock(timeZone)
      .formatToParts(instant)
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/**
 * The instant `day` shows `hour` o'clock in `timeZone`. A wall time a clock change skips is the
 * instant just after it, when the new offset begins, as Temporal's "compatible" rule reads it (in
 * Santiago and Havana the spring change skips midnight itself); one it repeats is the first.
 */
export function localTime(day: Date, hour: number, timeZone: string): Date {
  const wall = day.getTime() + hour * 3_600_000;
  // The instant `wall` names under the offset in force then, read once at the wall time taken as
  // UTC and once again at the instant that gives.
  const first = wall - (wallTime(new Date(wall), timeZone) - wall);
  const offset = wallTime(new Date(first), timeZone) - first;
  const found = new Date(wall - offset);
  // In a gap neither offset shows the wall time; the second reading is the new offset's first instant.
  return wallTime(found, timeZone) === wall ? found : new Date(first);
}
