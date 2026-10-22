// Wall-clock time in a time zone, without zod, so the engine and the browser read one rule: the
// engine's working calendar and the Delegate form's days at local midnight (wave 7, SA-6).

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
