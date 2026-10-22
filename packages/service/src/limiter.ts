import { ServiceError } from "./errors.ts";
import type { OperationContext } from "./registry/definition.ts";

/**
 * Counts events per key over a fixed window, kept in the process: past `most` in `windowMs`, a key
 * is slowed until its window is over. Used where an endpoint must neither check secrets nor write
 * rows without limit: an App's failed token requests, and an emailed link's code tries and
 * "I can't do this" posts (wave 7). The oldest keys go first once it holds 10,000, so it never only
 * grows.
 */
export function windowLimiter(most: number, windowMs: number) {
  const seen = new Map<string, { count: number; since: number }>();
  const live = (key: string, now: Date) => {
    const entry = seen.get(key);
    if (entry && now.getTime() - entry.since < windowMs) return entry;
    seen.delete(key);
    return undefined;
  };
  return {
    /** Whether `key` has used its window's allowance. */
    slowed: (key: string, now: Date): boolean => (live(key, now)?.count ?? 0) >= most,
    /** Counts one event for `key`. */
    count(key: string, now: Date): void {
      const entry = live(key, now);
      if (entry) entry.count += 1;
      else seen.set(key, { count: 1, since: now.getTime() });
      if (seen.size > 10_000) seen.delete(seen.keys().next().value as string);
    },
  };
}

/**
 * Each person's reads that run the engine over a draft (wave 7, review S6): a check runs 400 ms
 * after typing stops, so 120 a minute is a person at work, and a try or a replay runs only on a
 * press, so 30 a minute is.
 */
const engineReads = { check: windowLimiter(120, 60_000), try: windowLimiter(30, 60_000) };
export function limitEngineReads(
  ctx: Pick<OperationContext, "actor" | "now">,
  kind: "check" | "try",
) {
  const limiter = engineReads[kind];
  if (limiter.slowed(ctx.actor.id, ctx.now))
    throw new ServiceError(
      "unavailable",
      "Drafts are being checked faster than OfRecord runs them. Try again in a minute.",
    );
  limiter.count(ctx.actor.id, ctx.now);
}
