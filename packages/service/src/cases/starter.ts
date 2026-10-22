import { type SQL, sql } from "drizzle-orm";

/**
 * Who started a Case, by the one rule every place that names its starter reads (wave 5 exploratory
 * X-S8, wave 7 CL-1): the Member an App filed it for, else whoever started it. Its Role pools ask
 * this person as its starter, its list row and the Started by filter name them, and the Audit
 * package, the emailed pages and the notices say "Started by" them. The history entry of the start
 * still names whoever pressed Start, with this person as whom they acted for.
 */
export const starterIdOf = (c: {
  created_by_actor_id: string;
  requested_for_actor_id?: string | null;
}): string => c.requested_for_actor_id ?? c.created_by_actor_id;

/** `starterIdOf` in SQL, over the `cases` row aliased `c`. */
export const starterOf = (c: SQL): SQL =>
  sql`COALESCE(${c}.requested_for_actor_id, ${c}.created_by_actor_id)`;
