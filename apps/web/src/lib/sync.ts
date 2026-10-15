import type { EventType } from "@ofrecord/schemas";
import type { Output } from "./api";

// The store's cursor into the change feed (ADR 0011): which events it has applied, a pull of the
// delta after it, and the writes waiting for their own change to arrive (docs/client-architecture.md,
// The client store).

/** Whether change-feed position `a` is at or after `b`; both are decimal sequences. */
export const laterOrSame = (a: string, b: string): boolean =>
  a.length === b.length ? a >= b : a.length > b.length;

type Delta = Output<"get-sync-delta">;

type DeltaEvent = Delta["events"][number];

/**
 * Whether an event changes what this reader may read, so the client checks every row it holds
 * again: a grant or a membership change of the reader's own (or one that names no one, from before
 * events named their Member), and a Project archived or restored. Another Member's grant changes
 * only the settings' lists (`invalidationsFor`), as Linear tells a client of its own sync groups
 * alone; reading every list again on every grant in the Organization made each open client read
 * all of them at each one. A delegation changes no one's reads (its delegate already reads every
 * case, docs/tenancy-and-authorization.md), so `delegation.changed` reads only the lists it changes.
 */
function changesReads(event: DeltaEvent, reader: string | undefined): boolean {
  const targeted: EventType[] = ["role_grant.changed", "member.changed"];
  if (targeted.includes(event.type)) {
    const actor = event.payload.actor_id;
    return typeof actor !== "string" || reader === undefined || actor === reader;
  }
  return event.type === "project.changed" && "archived" in event.payload;
}

/** A read held from before the cursor asks for the events between this long after. */
export const PULL_MS = 50;
/**
 * How long a write waits for its own change to reach the store before its answer is applied
 * directly and its lists read again (settle on echo).
 */
export const ECHO_MS = 2000;
/** A failed pull is tried again after this long, or at the next event. */
const RETRY_MS = 2_000;

export interface SyncDeps {
  /** Reads the delta after a position. */
  delta: (after: string) => Promise<Delta>;
  /** Applies a delta to the store. */
  apply: (delta: Delta) => void;
  /** Checks every row held again, since what this reader may read changed. */
  recheck: () => void;
  /** The reader's own Actor, once the session is read. */
  reader: () => string | undefined;
  /** The feed cannot answer after the cursor: everything is read again. */
  reset: () => void;
}

export type Sync = ReturnType<typeof createSync>;

/**
 * The cursor starts at the position of the first read the store holds, and only a delta moves it
 * on. An event announced after it asks for a delta; one at or before it is a duplicate, or arrived
 * late, and is dropped, since the delta reads in feed order whatever order events arrive in. A read
 * held at a position before the cursor moves the cursor back to it, so the events between reach
 * its rows.
 */
export function createSync(deps: SyncDeps) {
  let cursor: string | undefined;
  // The newest position announced or asked for.
  let wanted: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let stopped = false;
  const waiters = new Set<{ id: string; done: (echoed: boolean) => void }>();

  const settleWaiters = () => {
    for (const waiter of waiters) {
      if (cursor === undefined || laterOrSame(cursor, waiter.id)) {
        waiters.delete(waiter);
        waiter.done(cursor !== undefined);
      }
    }
  };
  const behind = () => cursor !== undefined && wanted !== undefined && !laterOrSame(cursor, wanted);

  async function pullOnce(from: string) {
    const delta = await deps.delta(from);
    // A reset or a rewind while the delta was read: the next pull starts from where that left it.
    if (cursor !== from) return true;
    deps.apply(delta);
    cursor = delta.sync_id;
    if (delta.events.some((event) => changesReads(event, deps.reader()))) deps.recheck();
    settleWaiters();
    return delta.has_more;
  }

  /** Pulls while behind, or once at least when `force`; answers whether it ended without failing. */
  async function run(force: boolean) {
    try {
      let more = force;
      while (!stopped && cursor !== undefined && (more || behind())) {
        more = await pullOnce(cursor);
      }
      return true;
    } catch (error) {
      if (isAhead(error)) {
        api.reset();
        deps.reset();
      } else schedule(RETRY_MS);
      return false;
    }
  }

  function pull(force = false) {
    if (busy) return;
    busy = true;
    void run(force).then((ok) => {
      busy = false;
      if (ok && behind()) pull();
    });
  }

  function schedule(ms: number) {
    if (timer !== undefined || stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      pull();
    }, ms);
  }

  const want = (id: string) => {
    if (wanted === undefined || !laterOrSame(wanted, id)) wanted = id;
  };

  const api = {
    get cursor() {
      return cursor;
    },
    /** A read the store holds was made at `at`. */
    observe(at: string) {
      if (cursor !== undefined && laterOrSame(at, cursor)) return;
      const was = cursor;
      cursor = at;
      // Back to the read's position, then on to where the store had reached.
      if (was !== undefined) {
        want(was);
        schedule(PULL_MS);
      }
    },
    /**
     * The stream announced an event at `id`: the delta is asked for at once. The rest of a burst,
     * announced while it is read, is either in it already or asked for when it ends.
     */
    notify(id: string) {
      if (cursor === undefined || laterOrSame(cursor, id)) return;
      want(id);
      pull();
    },
    /** The stream opened: whatever came after the cursor is read. */
    kick() {
      if (cursor !== undefined) pull(true);
    },
    /**
     * Resolves once the store has applied the change at `id`, true, or after `ms`, false; at once
     * when the store holds nothing, false. A write's own change is asked for at once.
     */
    settle(id: string, ms: number): Promise<boolean> {
      if (cursor === undefined) return Promise.resolve(false);
      if (laterOrSame(cursor, id)) return Promise.resolve(true);
      want(id);
      clearTimeout(timer);
      timer = undefined;
      pull();
      return new Promise((resolve) => {
        const waiter = { id, done: resolve };
        waiters.add(waiter);
        setTimeout(() => {
          if (waiters.delete(waiter)) resolve(false);
        }, ms);
      });
    },
    /** The feed could not resume: the cursor is dropped until a read sets it again. */
    reset() {
      cursor = undefined;
      wanted = undefined;
      clearTimeout(timer);
      timer = undefined;
      for (const waiter of waiters) waiter.done(false);
      waiters.clear();
    },
    stop() {
      stopped = true;
      api.reset();
    },
  };
  return api;
}

/** The server refuses a cursor ahead of its feed, as after the database was reset. */
const isAhead = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { status?: number }).status === 400 &&
  (error as { code?: string }).code === "invalid";
