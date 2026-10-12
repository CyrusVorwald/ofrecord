import { sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

async function latestEntry(tx: Tx, caseId: string): Promise<Date | null> {
  const latest = await one<{ at: Date | null }>(
    tx,
    sql`SELECT occurred_at AS at FROM case_history WHERE case_id = ${caseId} ORDER BY sequence DESC LIMIT 1`,
  );
  return latest?.at ?? null;
}

/**
 * The instant a new entry records, read once the Case row is locked: `now`, unless the Case's
 * latest entry is later (a clock that stepped back, or two hosts whose clocks disagree), then that
 * entry's instant, so `occurred_at` never falls as `sequence` rises and a cut by time is a prefix
 * of the history. The caller passes a fresh clock reading taken after the lock, since a package
 * holds a share lock on the Case: an entry written after a package was read then records a later
 * instant than any `as_of` asked for before, and a package read twice is the same.
 */
export async function entryInstant(tx: Tx, caseId: string, now: Date): Promise<Date> {
  const latest = await latestEntry(tx, caseId);
  return latest && latest.getTime() > now.getTime() ? latest : now;
}

/**
 * The instant the rows of a projection repair record, read once the Case row is locked: `now`, a
 * clock reading the caller takes after the lock, as `entryInstant`'s, unless the Case's latest
 * entry is as late or later, then a millisecond after that entry, so a read as of that entry or
 * earlier is unchanged by the repair.
 */
export async function repairInstant(tx: Tx, caseId: string, now: Date): Promise<Date> {
  const latest = await latestEntry(tx, caseId);
  return latest && latest.getTime() >= now.getTime() ? new Date(latest.getTime() + 1) : now;
}
