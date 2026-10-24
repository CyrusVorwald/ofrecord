import { ServiceError } from "./errors.ts";
import type { OperationContext } from "./registry/definition.ts";

/** The most keys one limiter holds while they count, and again while they are slowed. */
const CAP = 100_000;
/** Every caller's key is short and bounded by the server: an id, a link's id, a client's /64. */
const MAX_KEY = 255;

/**
 * Counts events per key over a fixed window, kept in the process: past `most` in `windowMs`, a key
 * is slowed until its window is over. Used where an endpoint must neither check secrets nor write
 * rows without limit: an Installation's failed token requests, the sign-up form per client
 * address, an emailed link's code tries and "I can't do this" posts, and each person's engine reads
 * and import plans. Each limiter has its own maps, so a flood of one never touches another.
 *
 * Keys still counting and keys slowed are held apart, each in the order it arrived, so expired
 * ones are dropped from the front by time, never only when looked up again (runtime audit R2-2).
 * At the cap the oldest counting key goes: its window is the nearest to ending, and it loses at
 * most `most - 1` counts. A slowed key is never evicted, so no flood of other keys frees it. Only
 * when the slowed keys alone fill the cap, which takes the cap times `most` events in one window,
 * is a new key refused, and that is logged. Each process counts on its own until the limiters move
 * to Postgres (runtime R1-8; docs/deployment-profiles.md).
 */
export function windowLimiter(most: number, windowMs: number) {
  const counting = new Map<string, { count: number; since: number }>();
  const slowedSince = new Map<string, number>();
  let warnedAt = Number.NEGATIVE_INFINITY;
  const expired = (since: number, at: number) => at - since >= windowMs;
  const sweep = (at: number) => {
    for (const [key, entry] of counting) {
      if (!expired(entry.since, at)) break;
      counting.delete(key);
    }
    for (const [key, since] of slowedSince) {
      if (!expired(since, at)) break;
      slowedSince.delete(key);
    }
  };
  const check = (key: string) => {
    if (key.length > MAX_KEY)
      throw new RangeError(`A limiter key is at most ${MAX_KEY} characters.`);
  };
  return {
    /** Whether `key` has used its window's allowance, or is new while slowed keys fill the cap. */
    slowed(key: string, now: Date): boolean {
      check(key);
      const at = now.getTime();
      sweep(at);
      const since = slowedSince.get(key);
      if (since !== undefined) return !expired(since, at);
      if (counting.has(key) || slowedSince.size < CAP) return false;
      if (at - warnedAt >= windowMs) {
        warnedAt = at;
        console.warn(`limiter: ${CAP} keys slowed at once; new keys are refused until some expire`);
      }
      return true;
    },
    /** Counts one event for `key`. */
    count(key: string, now: Date): void {
      check(key);
      const at = now.getTime();
      sweep(at);
      if (slowedSince.has(key)) return;
      let entry = counting.get(key);
      if (entry && expired(entry.since, at)) {
        counting.delete(key);
        entry = undefined;
      }
      if (!entry) {
        if (counting.size >= CAP) counting.delete(counting.keys().next().value as string);
        entry = { count: 0, since: at };
        counting.set(key, entry);
      }
      entry.count += 1;
      if (entry.count >= most) {
        counting.delete(key);
        slowedSince.set(key, entry.since);
      }
    },
    /** How many keys it holds, counting and slowed. */
    size: () => counting.size + slowedSince.size,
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
