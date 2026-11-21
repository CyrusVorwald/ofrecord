import { LIST_EXPORTS_PER_MINUTE } from "@ofrecord/schemas/contracts/exports";
import { tooManyRequests } from "./errors.ts";
import type { OperationContext } from "./registry/definition.ts";

/** The most keys one limiter holds while they count, and again while they are slowed. */
const CAP = 100_000;
/** Every caller's key is short and bounded by the server: an id, a link's id, a client's /64. */
const MAX_KEY = 255;

/** One key's window: its events so far, when the window began, and whether it is slowed. */
interface Window {
  count: number;
  since: number;
  slowed: boolean;
}

/**
 * Keys in the order something happened to them, with a head index, so taking the oldest is O(1)
 * amortized. A `Map` cannot be that queue: each delete from its front leaves a hole the next walk
 * from the front passes again (runtime audit R2-2, 13 s for 100,000 counts at the cap).
 */
function arrivals() {
  let items: [string, Window][] = [];
  let head = 0;
  return {
    push: (key: string, window: Window) => {
      items.push([key, window]);
    },
    peek: (): [string, Window] | undefined => items[head],
    shift() {
      head += 1;
      // Compacted once the taken half outweighs the rest.
      if (head > 1024 && head * 2 > items.length) {
        items = items.slice(head);
        head = 0;
      }
    },
  };
}

/**
 * Counts events per key over a fixed window, kept in the process: past `most` in `windowMs`, a key
 * is slowed until its window is over. Used where an endpoint must neither check secrets nor write
 * rows without limit: an Installation's failed token requests, the sign-up form per client
 * address, an emailed link's code tries and "I can't do this" posts, and each person's engine reads
 * and import plans. Each limiter has its own keys, so a flood of one never touches another.
 *
 * A key's window ends exactly `windowMs` after its first event, whatever else the limiter holds:
 * an expired key, slowed or not, is counted afresh (runtime audit R2-2). Keys still counting and
 * keys slowed are queued apart, each in the order it got there, so expired ones are dropped from
 * the front by time and the oldest counting key is found at once. At the cap the oldest counting
 * key goes: its window is the nearest to ending, and it loses at most `most - 1` counts. A slowed
 * key is never evicted, so no flood of other keys frees it. Only when the slowed keys alone fill
 * the cap, which takes the cap times `most` events in one window, is a new key refused, and that
 * is logged. Each process counts on its own until the limiters move to Postgres (runtime R1-8;
 * docs/deployment-profiles.md).
 */
export function windowLimiter(most: number, windowMs: number) {
  const windows = new Map<string, Window>();
  const counting = arrivals();
  const slowedOnes = arrivals();
  const held = { counting: 0, slowed: 0 };
  let warnedAt = Number.NEGATIVE_INFINITY;
  const expired = (w: Window, at: number) => at - w.since >= windowMs;
  const forget = (key: string, w: Window) => {
    windows.delete(key);
    held[w.slowed ? "slowed" : "counting"] -= 1;
  };
  /** Whether a queued item is still the key's live window in that queue. */
  const current = (key: string, w: Window, slowed: boolean) =>
    windows.get(key) === w && w.slowed === slowed;
  /** Drops expired windows, and stale items, from the front of a queue. */
  const sweep = (queue: ReturnType<typeof arrivals>, slowed: boolean, at: number) => {
    for (let next = queue.peek(); next; next = queue.peek()) {
      const [key, w] = next;
      if (current(key, w, slowed) && !expired(w, at)) return;
      if (current(key, w, slowed)) forget(key, w);
      queue.shift();
    }
  };
  /** The key's window while it lasts; an expired one is forgotten here. */
  const live = (key: string, at: number) => {
    if (key.length > MAX_KEY)
      throw new RangeError(`A limiter key is at most ${MAX_KEY} characters.`);
    sweep(counting, false, at);
    sweep(slowedOnes, true, at);
    const w = windows.get(key);
    if (w && expired(w, at)) {
      forget(key, w);
      return undefined;
    }
    return w;
  };
  /** Evicts the oldest key still counting. */
  const evictOldest = () => {
    for (let next = counting.peek(); next; next = counting.peek()) {
      counting.shift();
      const [key, w] = next;
      if (current(key, w, false)) return forget(key, w);
    }
  };
  /**
   * How long `key` waits before it may count again, in ms, 0 when it may now: a slowed key, to the
   * end of its own window, when `live` forgets it; a new key refused because slowed keys fill the
   * cap, to the end of the oldest slowed key's window, which frees the first place. Never past one
   * window, even if the clock went back since the key's first event.
   */
  const wait = (key: string, now: Date): number => {
    const at = now.getTime();
    const w = live(key, at);
    if (w) return w.slowed ? Math.min(windowMs, w.since + windowMs - at) : 0;
    if (held.slowed < CAP) return 0;
    if (at - warnedAt >= windowMs) {
      warnedAt = at;
      console.warn(`limiter: ${CAP} keys slowed at once; new keys are refused until some expire`);
    }
    const oldest = slowedOnes.peek();
    return oldest ? Math.min(windowMs, oldest[1].since + windowMs - at) : windowMs;
  };
  return {
    wait,
    /** Whether `key` has used its window's allowance, or is new while slowed keys fill the cap. */
    slowed: (key: string, now: Date): boolean => wait(key, now) > 0,
    /** Counts one event for `key`. */
    count(key: string, now: Date): void {
      const at = now.getTime();
      let w = live(key, at);
      if (w?.slowed) return;
      if (!w) {
        if (held.counting >= CAP) evictOldest();
        w = { count: 0, since: at, slowed: false };
        windows.set(key, w);
        counting.push(key, w);
        held.counting += 1;
      }
      w.count += 1;
      if (w.count < most) return;
      w.slowed = true;
      held.counting -= 1;
      held.slowed += 1;
      slowedOnes.push(key, w);
    },
    /** How many keys it holds, counting and slowed. */
    size: () => windows.size,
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
  const wait = limiter.wait(ctx.actor.id, ctx.now);
  if (wait > 0)
    throw tooManyRequests(
      "Drafts are being checked faster than OfRecord runs them. Try again in a minute.",
      wait,
    );
  limiter.count(ctx.actor.id, ctx.now);
}

/**
 * Each person's dry runs of a write (docs/security.md): a form refused in the
 * browser sends one beside its refusal, so 60 a minute is a person at work, and a run of probes for
 * taken names, which leave no row, is slowed as a run of writes would be.
 */
const dryRuns = windowLimiter(60, 60_000);
export function limitDryRuns(actorId: string, now: Date) {
  const wait = dryRuns.wait(actorId, now);
  if (wait > 0)
    throw tooManyRequests(
      "Changes are being checked faster than OfRecord checks them. Try again in a minute.",
      wait,
    );
  dryRuns.count(actorId, now);
}

/**
 * Each person's list exports (wave 7, review N7): each reads the whole list and builds its file, so
 * a person at work asks for a few a minute, and a loop of them is slowed before it costs the
 * database more than a page of reads would. Counted in the process, as the dry runs and every
 * other limiter here are (second review N10): exact in the one process a deployment runs today,
 * and a per-process count would at worst allow ten a minute per process. It moves to Postgres
 * with the others (runtime R1-8), not alone: a table of its own would be the one shared limiter.
 */
const listExports = windowLimiter(LIST_EXPORTS_PER_MINUTE, 60_000);
export function limitListExports(ctx: Pick<OperationContext, "actor" | "now">) {
  const wait = listExports.wait(ctx.actor.id, ctx.now);
  if (wait > 0)
    throw tooManyRequests(
      "Lists are being exported faster than OfRecord builds them. Try again in a minute.",
      wait,
    );
  listExports.count(ctx.actor.id, ctx.now);
}
