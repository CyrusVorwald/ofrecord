import { type Listener, type ListenOptions, listen } from "@ofrecord/db/notify";
import type { Clock } from "@ofrecord/ports";
import type { EventMessage } from "@ofrecord/schemas";
import {
  EVENTS_CHANNEL,
  EventNotification,
  type OwnNotice,
  type Service,
  type VersionDraftNotice,
  WORKER_CONCURRENCY,
} from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";
import { inTurn, TurnSkipped } from "./at-most.ts";
import { type CallerDeps, callerFrom, errorResponse, logFailure, notSignedIn } from "./caller.ts";
import { API_BASE } from "./router.ts";

/**
 * Server-sent events (docs/api-surface.md, REST conventions): cookie-authenticated, scoped to the
 * Organization and the Projects the session's Actor reads through row-level security (the reads run
 * as that Actor, never as the worker), each message the row of `events` it announces and no `event:` name
 * so one listener receives them all. One connection per process listens on the Postgres channel
 * the service notifies on commit; each open stream is woken for its Organization and reads what it
 * has not sent yet. A heartbeat keeps the connection open, and a slower poll covers a missed wake.
 * The session is checked again at the poll's pace in wall time, however often the Organization
 * wakes the stream, and closing the hub ends every stream, so a shutdown waits on none.
 *
 * The stream's cursor is the events' `sequence`, which rises in commit order within an
 * Organization (packages/service/src/events.ts), so every event below an announced sequence has
 * committed. It moves past events the Member cannot see, so a Member of a quiet Project in a busy
 * Organization does not read them again on every wake: once a read returns less than a full page,
 * everything visible up to the highest sequence announced before the read began has been sent,
 * and the cursor moves to it. A poll with no notification reads the Organization's newest sequence
 * instead, which is a number and not a row.
 *
 * The cursor is the change feed's (ADR 0011): each message's SSE id is its `sequence`, and each
 * heartbeat carries the cursor too, so a reconnect resumes past events the Member cannot see. A
 * stream opened with `Last-Event-ID`, which a browser sends when it reconnects, or with `?after=`,
 * replays what the Member can see after it, as the stream reads, when at most `resumeEvents`
 * follow it and the first is younger than `resumeMs`; otherwise, or for a cursor it cannot read,
 * it sends `event: reset`, with the newest sequence as its id, and goes on from there.
 */
const HEARTBEAT_MS = 15_000;
const POLL_EVERY_TICKS = 4;
const PAGE = 500;
const RESUME_EVENTS = 5000;
const RESUME_MS = 24 * 60 * 60 * 1000;

/** The stream's timing, page size, and resume bound, injectable so a test can watch each without waiting. */
export interface StreamTiming {
  heartbeatMs: number;
  pollEveryTicks: number;
  page: number;
  resumeEvents: number;
  resumeMs: number;
}

export interface EventHub {
  /**
   * Wakes the streams of one Organization, which the service's notification payload names, with
   * the last event sequence the notifying transaction wrote.
   */
  wake(organizationId: string, lastSequence?: number): void;
  subscribe(organizationId: string, listener: (lastSequence?: number) => void): () => void;
  /**
   * Tells one Member's own streams that their unsent words at a place (wave 4) or their display of
   * a list (wave 6) changed; nothing else hears it, and it wakes no read of events.
   */
  tellWriter(notice: OwnNotice): void;
  subscribeWriter(actorId: string, listener: (notice: OwnNotice) => void): () => void;
  /**
   * Tells an Organization's streams that a draft of a definition changed (AU-11); each stream
   * passes it on only to a reader who may save that definition's versions.
   */
  tellDefiners(organizationId: string, notice: VersionDraftNotice): void;
  subscribeDefiners(
    organizationId: string,
    listener: (notice: VersionDraftNotice) => void,
  ): () => void;
  /** Aborted by `close`, which ends every open stream. */
  closing: AbortSignal;
  close(): Promise<void>;
}

/** The later of two event sequences. */
const later = (a: number | null, b: number | null | undefined): number | null =>
  b != null && (a === null || b > a) ? b : a;

export interface EventHubOptions {
  databaseUrl: string;
  onError?: (e: unknown) => void;
  /** The listener's timing, for a test. */
  listen?: Pick<ListenOptions, "probeMs" | "answerMs"> | undefined;
}

export function createEventHub(input: EventHubOptions): EventHub {
  const subscribers = new Map<string, Set<(lastSequence?: number) => void>>();
  const writers = new Map<string, Set<(notice: OwnNotice) => void>>();
  const definers = new Map<string, Set<(notice: VersionDraftNotice) => void>>();
  const tellDefiners = (organizationId: string, notice: VersionDraftNotice) => {
    for (const fn of definers.get(organizationId) ?? []) fn(notice);
  };
  const tellWriter = (notice: OwnNotice) => {
    const actorId = "unsent" in notice ? notice.unsent.actor_id : notice.view_preference.actor_id;
    for (const fn of writers.get(actorId) ?? []) fn(notice);
  };
  const closing = new AbortController();
  const wake = (organizationId: string, lastSequence?: number) => {
    for (const fn of subscribers.get(organizationId) ?? []) fn(lastSequence);
  };
  // The connection opens with the first stream, so a process that serves no stream holds none.
  let listener: Listener | undefined;
  const ensureListening = () => {
    listener ??= listen({
      connectionString: input.databaseUrl,
      channel: EVENTS_CHANNEL,
      onMessage: (payload) => {
        // A payload this process does not understand wakes no one; the poll covers it.
        const parsed = EventNotification.safeParse(tryJson(payload));
        if (!parsed.success) return;
        const notice = parsed.data;
        if ("unsent" in notice) tellWriter({ unsent: notice.unsent });
        else if ("view_preference" in notice)
          tellWriter({ view_preference: notice.view_preference });
        else if ("version_draft" in notice)
          tellDefiners(notice.organization_id, notice.version_draft);
        else wake(notice.organization_id, notice.last_sequence);
      },
      onError: input.onError,
      // Notifications sent while no connection listened are gone: every Organization's streams
      // read once now rather than at their next poll (runtime R3-5). Own and draft notices from the
      // gap are not sent again.
      onReconnect: () => {
        for (const organizationId of subscribers.keys()) wake(organizationId);
      },
      ...input.listen,
    });
  };
  return {
    wake,
    subscribe(organizationId, fn) {
      ensureListening();
      return joined(subscribers, organizationId, fn);
    },
    tellWriter,
    subscribeWriter(actorId, fn) {
      ensureListening();
      return joined(writers, actorId, fn);
    },
    tellDefiners,
    subscribeDefiners(organizationId, fn) {
      ensureListening();
      return joined(definers, organizationId, fn);
    },
    closing: closing.signal,
    close: async () => {
      closing.abort();
      await listener?.close();
      listener = undefined;
    },
  };
}

/** Adds `fn` to the set under `key`; the answer removes it, and the set once empty. */
function joined<T>(sets: Map<string, Set<T>>, key: string, fn: T): () => void {
  const set = sets.get(key) ?? new Set();
  set.add(fn);
  sets.set(key, set);
  return () => {
    set.delete(fn);
    if (set.size === 0 && sets.get(key) === set) sets.delete(key);
  };
}

const tryJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * How many of the event streams' reads run at once (runtime R3-6): every commit wakes each open
 * stream of its Organization, and each reads in its own transaction, so hundreds of streams could
 * take the whole pool. They get half of what the jobs worker (its slots, a renewal, maintenance)
 * leaves, at least 1, so requests always keep at least as many clients as the streams: 1 at the
 * floor of 8, 2 at the default of 10.
 */
export const streamReadsAtOnce = (poolMax: number): number =>
  Math.max(1, Math.floor((poolMax - WORKER_CONCURRENCY - 2) / 2));

/**
 * How many of the pool's clients stay free when the streams borrow past their share: room for the
 * jobs worker's slots, which are usually idle, to start again without waiting long. A request that
 * arrives just after a borrow waits at most one read, about 10 ms.
 */
const BORROW_KEEP = 4;

/** The pool's clients free now, none while anything waits for one: what the streams may borrow. */
export const spareClients = (pool: {
  waitingCount: number;
  totalCount: number;
  idleCount: number;
  options: { max?: number | undefined };
}): number =>
  pool.waitingCount > 0 ? 0 : (pool.options.max ?? 10) - pool.totalCount + pool.idleCount;

export function bindEventStream(
  app: Hono<Env>,
  deps: CallerDeps & {
    service: Pick<Service, "sessions" | "events">;
    clock: Clock;
    hub: EventHub;
    timing?: Partial<StreamTiming>;
    /**
     * How many stream reads run at once in this process (`streamReadsAtOnce`), and, with `spare`,
     * the pool's free clients, which they may borrow past that while `BORROW_KEEP` stay free.
     */
    share: { readsAtOnce: number; spare?: (() => number) | undefined };
  },
): void {
  const { readsAtOnce, spare } = deps.share;
  const reading = inTurn(readsAtOnce, spare ? { spare, keep: BORROW_KEEP } : undefined);
  const timing = {
    heartbeatMs: HEARTBEAT_MS,
    pollEveryTicks: POLL_EVERY_TICKS,
    page: PAGE,
    resumeEvents: RESUME_EVENTS,
    resumeMs: RESUME_MS,
    ...deps.timing,
  };
  app.get(`${API_BASE}/events/stream`, async (c) => {
    const caller = await callerFrom(c, deps);
    if (!caller) return errorResponse(c, notSignedIn());
    const signedIn = async () => (await callerFrom(c, deps)) !== null;
    return streamEvents(c, caller.session, {
      ...deps,
      timing,
      signedIn,
      reading,
      cursor: cursorOf(c),
    });
  });
}

/**
 * The cursor a stream was opened with: `Last-Event-ID`, which a browser sends on its own
 * reconnect, else `?after=`; `given` with a null value when it is not a sequence.
 */
function cursorOf(c: Context): { given: boolean; value: number | null } {
  const raw = c.req.header("last-event-id") ?? c.req.query("after");
  if (raw === undefined || raw === "") return { given: false, value: null };
  return { given: true, value: /^\d{1,15}$/.test(raw) ? Number(raw) : null };
}

/**
 * Where a stream starts: after its cursor when it can resume there, else at the Organization's
 * newest, with a `reset` sent when a cursor it could not honour was given.
 */
async function startingPoint(
  stream: SSEStreamingApi,
  session: BoundSession,
  deps: Pick<StreamDeps, "service" | "clock" | "timing" | "cursor" | "reading">,
): Promise<number | null> {
  const { cursor, timing, service, reading } = deps;
  const after = cursor.value;
  if (
    after !== null &&
    (await reading(() =>
      service.events.resumable(session, {
        after,
        events: timing.resumeEvents,
        since: new Date(deps.clock.now().getTime() - timing.resumeMs),
      }),
    ))
  ) {
    return after;
  }
  const newest = await reading(() => service.events.newestInOrganization(session));
  if (cursor.given) {
    await stream.writeSSE({
      event: "reset",
      id: String(newest ?? 0),
      data: JSON.stringify({
        type: "reset",
        occurred_at: deps.clock.now().toISOString(),
      } satisfies EventMessage),
    });
  }
  return newest;
}

type BoundSession = { organizationId: string; actorId: string };

/** The message one of the Member's own notices sends. */
function ownMessage(notice: OwnNotice, occurredAt: string): EventMessage {
  if ("unsent" in notice) {
    const {
      case_id,
      record_id,
      process_id = null,
      form_id = null,
      policy_id = null,
      object_id = null,
      place,
    } = notice.unsent;
    return {
      type: "unsent_text.changed",
      case_id,
      record_id,
      process_id,
      form_id,
      policy_id,
      object_id,
      place,
      occurred_at: occurredAt,
    };
  }
  const { project_id, view_key } = notice.view_preference;
  return { type: "view_preference.changed", project_id, view_key, occurred_at: occurredAt };
}

/** Sends each change to another's draft of a definition, with no id; answers how many it sent. */
async function tellDrafts(stream: SSEStreamingApi, notices: VersionDraftNotice[], clock: Clock) {
  for (const { kind, definition_id, actor_id } of notices) {
    const message: EventMessage = {
      type: "version_draft.changed",
      kind,
      definition_id,
      actor_id,
      occurred_at: clock.now().toISOString(),
    };
    await stream.writeSSE({ data: JSON.stringify(message) });
  }
  return notices.length;
}

/**
 * Sends each change to the Member's unsent words or list preferences, with no id; answers how many
 * it sent.
 */
async function tellOwn(stream: SSEStreamingApi, notices: OwnNotice[], clock: Clock) {
  for (const notice of notices) {
    const message = ownMessage(notice, clock.now().toISOString());
    await stream.writeSSE({ data: JSON.stringify(message) });
  }
  return notices.length;
}

/**
 * Sends what waits apart from the change feed: the Member's own changes, and each draft notice of a
 * definition where the reader may define, judged in memory (runtime R3-1); answers how many it sent.
 */
async function tellWaiting(
  stream: SSEStreamingApi,
  told: OwnNotice[],
  drafts: VersionDraftNotice[],
  defines: (projectId: string | null) => boolean,
  clock: Clock,
) {
  const mine = await tellOwn(stream, told.splice(0), clock);
  const definable = drafts.splice(0).filter((notice) => defines(notice.project_id));
  return mine + (await tellDrafts(stream, definable, clock));
}

/**
 * Sends every change after `last` the reader sees, a page at a time while the stream lives, and
 * moves the cursor to the ceiling taken before the read: everything up to it has committed, and
 * what the reader did not see up to it is another Project's. Answers the cursor and how many it sent.
 * The ceiling is taken, and `at.begin` called, as the first read starts, after any wait for the
 * streams' share of the pool, so a wake that lands while the stream waits is covered by this read.
 */
async function tellChanges(
  stream: SSEStreamingApi,
  session: BoundSession,
  deps: StreamDeps,
  at: {
    last: number | null;
    announced: () => number | null;
    polling: boolean;
    begin: () => void;
  },
  alive: () => boolean,
) {
  const { events } = deps.service;
  let { last } = at;
  let sent = 0;
  let ceiling: number | null = null;
  let begun = false;
  const begin = () => {
    if (begun) return;
    begun = true;
    at.begin();
    ceiling = at.announced();
  };
  if (at.polling)
    ceiling = later(
      ceiling,
      await deps.reading(() => {
        begin();
        return events.newestInOrganization(session);
      }),
    );
  let rows: Awaited<ReturnType<typeof events.after>>;
  do {
    rows = await deps.reading(() => {
      begin();
      return events.after(session, last, deps.timing.page);
    });
    for (const { sequence, message } of rows) {
      last = sequence;
      sent += 1;
      await stream.writeSSE({ id: String(sequence), data: JSON.stringify(message) });
    }
  } while (rows.length === deps.timing.page && alive());
  return { last: later(last, ceiling), sent };
}

interface StreamDeps {
  service: Pick<Service, "events">;
  clock: Clock;
  hub: EventHub;
  timing: StreamTiming;
  /** Whether the session still stands; a stream whose session was revoked or expired ends. */
  signedIn: () => Promise<boolean>;
  /**
   * Runs one of the stream's reads within the streams' share of the pool (runtime R3-6), so they
   * queue among themselves and not in front of requests and the jobs worker. A read whose stream
   * has ended (`ended`) is dropped from the line, rejecting with `TurnSkipped`.
   */
  reading: <T>(read: () => Promise<T>, ended?: AbortSignal) => Promise<T>;
  cursor: { given: boolean; value: number | null };
}

function streamEvents(c: Context, session: BoundSession, given: StreamDeps) {
  const recheckMs = given.timing.heartbeatMs * given.timing.pollEveryTicks;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  return streamSSE(c, async (stream) => {
    // Once the stream ends, a read it still waits to make is dropped: a closed tab, a shutdown,
    // or a browser reconnecting past its silence limit never spends the streams' share.
    const ended = new AbortController();
    const deps: StreamDeps = {
      ...given,
      reading: (read) => given.reading(read, ended.signal),
    };
    let alive = !deps.hub.closing.aborted;
    let woken = false;
    let wake: (() => void) | undefined;
    // The highest sequence a notification has announced; every event below it has committed.
    let announced: number | null = null;
    // A wake that lands while a read or write is in flight is kept, not lost.
    const unsubscribe = deps.hub.subscribe(session.organizationId, (lastSequence) => {
      announced = later(announced, lastSequence);
      woken = true;
      wake?.();
    });
    // The Member's own unsent words or list preferences changed elsewhere: told with no id, so
    // the cursor stays.
    const told: OwnNotice[] = [];
    const unsubscribeWriter = deps.hub.subscribeWriter(session.actorId, (notice) => {
      told.push(notice);
      wake?.();
    });
    // Someone else's draft of a definition (AU-11): told with no id, never the words, to a reader
    // who may save its versions there. Where they may is read when the stream opens and at each
    // session recheck, and each notice is judged against it in memory, never by a read of its own
    // (runtime R3-1): a draft's notice goes to every stream in the Organization at each keystroke.
    const drafts: VersionDraftNotice[] = [];
    const unsubscribeDefiners = deps.hub.subscribeDefiners(session.organizationId, (notice) => {
      if (notice.actor_id === session.actorId) return;
      drafts.push(notice);
      wake?.();
    });
    const stop = () => {
      alive = false;
      ended.abort();
      wake?.();
    };
    stream.onAbort(stop);
    deps.hub.closing.addEventListener("abort", stop);
    try {
      let defines = await deps.reading(() => deps.service.events.definer(session));
      let last = await startingPoint(stream, session, deps);
      let ticks = 0;
      // The first pass reads what follows the starting point, but takes no new ceiling: the
      // starting point just read it.
      let first = true;
      let checked = performance.now();
      while (alive) {
        let sent = await tellWaiting(stream, told, drafts, defines, deps.clock);
        const polling = !first && ticks % deps.timing.pollEveryTicks === 0;
        // Sign-out or removal ends an open stream within a poll's time, woken or not.
        if (performance.now() - checked >= recheckMs) {
          if (!(await deps.reading(deps.signedIn))) break;
          defines = await deps.reading(() => deps.service.events.definer(session));
          checked = performance.now();
        }
        if (woken || polling || first) {
          first = false;
          const told = await tellChanges(
            stream,
            session,
            deps,
            {
              last,
              announced: () => announced,
              polling,
              begin: () => {
                woken = false;
              },
            },
            () => alive,
          );
          last = told.last;
          sent += told.sent;
        }
        if (sent === 0) {
          // The cursor as its id, so a reconnect resumes past what this Member cannot see.
          await stream.writeSSE({
            id: String(last ?? 0),
            data: JSON.stringify({
              type: "heartbeat",
              occurred_at: deps.clock.now().toISOString(),
            } satisfies EventMessage),
          });
        }
        if (woken || told.length > 0) continue;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, deps.timing.heartbeatMs);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = undefined;
        ticks += 1;
      }
    } catch (error) {
      // The stream ends, and the client's EventSource comes back; the failure is logged as every
      // other is, a busy database in one line, never by Hono's raw console.error (quality api A-24).
      // A read dropped because the stream had already ended is no failure.
      if (!(error instanceof TurnSkipped)) logFailure(String(c.get("requestId")), error);
    } finally {
      unsubscribe();
      unsubscribeWriter();
      unsubscribeDefiners();
      deps.hub.closing.removeEventListener("abort", stop);
    }
  });
}
