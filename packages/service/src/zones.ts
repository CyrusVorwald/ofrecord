const reported = new Set<string>();

/**
 * A stored zone this runtime no longer knows (a time zone database that dropped or renamed it) is
 * read in UTC by the schemas' wall-clock rule, which has no log; it is said here, once per zone and
 * event per process, so a deadline or a summary timed in the wrong zone is never silent (wave 5
 * fix phase, N6). Every zone written is checked first (`timeZone`, inputs.ts), so only a runtime
 * change can bring one. Answers the zone, for the reader to use as it is.
 */
export function reportedZone(zone: string, event: string, message: string): string {
  if (reported.has(`${event}:${zone}`)) return zone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    reported.add(`${event}:${zone}`);
    console.warn(JSON.stringify({ event, zone, message }));
  }
  return zone;
}
