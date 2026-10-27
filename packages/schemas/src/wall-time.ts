// Days, instants, and wall-clock time in a time zone, without zod, so the engine, the browser and
// the contracts read one rule: the engine's working calendar, the Delegate form's days at local
// midnight (wave 7, SA-6), the case query's days, and which days and instants Postgres holds.

const DAY_MS = 86_400_000;

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]\d{2}:[0-5]\d)$/;
/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:[0-5]\d)$/;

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

/**
 * An RFC 3339 instant with its offset that Postgres holds as a timestamptz: hours 00 to 23, its
 * seconds, any fraction, a day that exists. The one rule for an instant: the case query checks with
 * it, and `instantOf` refines with it. Both refuse a leap second (`23:59:60`), which RFC 3339 and
 * Postgres take; no clock OfRecord reads writes one, so that is consistent and harmless.
 */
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
 * The instant `day` shows `hour` o'clock in `timeZone`. A wall time a clock change repeats is the
 * first; one it skips is read under the offset before the change, as Temporal's "compatible" rule
 * reads it, so a skipped midnight (Santiago, Havana, Cairo, Beirut) is the new offset's first
 * instant.
 */
export function localTime(day: Date, hour: number, timeZone: string): Date {
  return instantOfWallTime(day.getTime() + hour * 3_600_000, timeZone);
}

/**
 * The instant whose wall clock in `timeZone` reads `wall` (a wall time as if it were UTC, in
 * milliseconds), by `localTime`'s rule for a time a clock change repeats or skips.
 */
export function instantOfWallTime(wall: number, timeZone: string): Date {
  // The offsets in force a day either side, which a wall time names at most two instants by.
  const candidates = [
    ...new Set([wall - DAY_MS, wall + DAY_MS].map((t) => wallTime(new Date(t), timeZone) - t)),
  ].map((offset) => wall - offset);
  const shown = candidates.filter((t) => wallTime(new Date(t), timeZone) === wall);
  // Shown twice, a change repeats it: the first. Shown never, a change skips it: read under the
  // offset before the change, the later instant, which is the new offset's first.
  return new Date(shown.length > 0 ? Math.min(...shown) : Math.max(...candidates));
}
