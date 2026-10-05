import { type Listener, listen } from "@ofrecord/db/notify";
import type { Clock } from "@ofrecord/ports";
import type { EventMessage } from "@ofrecord/schemas";
import {
  EVENTS_CHANNEL,
  EventNotification,
  type Service,
  type StoredEvent,
} from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { type CallerDeps, callerFrom, errorResponse, notSignedIn } from "./caller.ts";

/**
 * Server-sent events (docs/api-surface.md, REST conventions): cookie-authenticated, scoped to the
 * Organization and the Projects the session's Actor reads through row-level security (the reads run
 * as that Actor, never as the worker), each message the row of `events` it announces and no `event:` name
 * so one listener receives them all. One connection per process listens on the Postgres channel
 * the service notifies on commit; each open stream is woken for its Organization and reads what it
 * has not sent yet. A heartbeat keeps the connection open, and a slower poll covers a missed wake.
 *
 * The stream's cursor is the events' `sequence`, which rises in commit order within an
 * Organization (packages/service/src/events.ts), so every event below an announced sequence has
 * committed. It moves past events the Member cannot see, so a Member of a quiet Project in a busy
 * Organization does not read them again on every wake: once a read returns less than a full page,
 * everything visible up to the highest sequence announced before the read began has been sent,
 * and the cursor moves to it. A poll with no notification reads the Organization's newest sequence
 * instead, which is a number and not a row.
 */
const HEARTBEAT_MS = 15_000;
const POLL_EVERY_TICKS = 4;
const PAGE = 500;

/** The stream's timing, injectable so a test can watch a heartbeat and the poll fallback. */
export interface StreamTiming {
  heartbeatMs: number;
  pollEveryTicks: number;
}

export interface EventHub {
  /**
   * Wakes the streams of one Organization, which the service's notification payload names, with
   * the last event sequence the notifying transaction wrote.
   */
  wake(organizationId: string, lastSequence?: number): void;
  subscribe(organizationId: string, listener: (lastSequence?: number) => void): () => void;
  close(): Promise<void>;
}

/** The later of two event sequences. */
const later = (a: number | null, b: number | null | undefined): number | null =>
  b != null && (a === null || b > a) ? b : a;

export function createEventHub(input: {
  databaseUrl: string;
  onError?: (e: unknown) => void;
}): EventHub {
  const subscribers = new Map<string, Set<(lastSequence?: number) => void>>();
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
        if (parsed.success) wake(parsed.data.organization_id, parsed.data.last_sequence);
      },
      onError: input.onError,
    });
  };
  return {
    wake,
    subscribe(organizationId, fn) {
      ensureListening();
      const set = subscribers.get(organizationId) ?? new Set();
      set.add(fn);
      subscribers.set(organizationId, set);
      return () => {
        set.delete(fn);
        if (set.size === 0 && subscribers.get(organizationId) === set) {
          subscribers.delete(organizationId);
        }
      };
    },
    close: async () => {
      await listener?.close();
      listener = undefined;
    },
  };
}

const tryJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export function bindEventStream(
  app: Hono<Env>,
  deps: CallerDeps & {
    service: Pick<Service, "sessions" | "events">;
    clock: Clock;
    hub: EventHub;
    timing?: Partial<StreamTiming>;
  },
): void {
  const timing: StreamTiming = {
    heartbeatMs: deps.timing?.heartbeatMs ?? HEARTBEAT_MS,
    pollEveryTicks: deps.timing?.pollEveryTicks ?? POLL_EVERY_TICKS,
  };
  app.get("/api/v1/events/stream", async (c) => {
    const caller = await callerFrom(c, deps);
    if (!caller) return errorResponse(c, notSignedIn());
    const signedIn = async () => (await callerFrom(c, deps)) !== null;
    return streamEvents(c, caller.session, { ...deps, timing, signedIn });
  });
}

function streamEvents(
  c: Context,
  session: { organizationId: string; actorId: string },
  deps: {
    service: Pick<Service, "events">;
    clock: Clock;
    hub: EventHub;
    timing: StreamTiming;
    /** Whether the session still stands; a stream whose session was revoked or expired ends. */
    signedIn: () => Promise<boolean>;
  },
) {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  return streamSSE(c, async (stream) => {
    let alive = true;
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
    stream.onAbort(() => {
      alive = false;
      wake?.();
    });
    try {
      let last = await deps.service.events.newestInOrganization(session);
      let ticks = 0;
      while (alive) {
        let sent = 0;
        const polling = ticks % deps.timing.pollEveryTicks === 0;
        // Checked at the poll's pace, so sign-out or removal ends an open stream within a poll.
        if (polling && ticks > 0 && !(await deps.signedIn())) break;
        if (woken || polling) {
          woken = false;
          // Taken before the read, so every event up to it has committed and the read sees it.
          let ceiling: number | null = announced;
          if (polling) {
            ceiling = later(ceiling, await deps.service.events.newestInOrganization(session));
          }
          let rows: StoredEvent[];
          do {
            rows = await deps.service.events.after(session, last, PAGE);
            for (const row of rows) {
              last = row.sequence;
              sent += 1;
              await stream.writeSSE({
                id: row.id,
                data: JSON.stringify({
                  id: row.id,
                  type: row.type,
                  subject_id: row.subject_id,
                  project_id: row.project_id,
                  case_id: row.case_id,
                  occurred_at:
                    row.occurred_at instanceof Date
                      ? row.occurred_at.toISOString()
                      : row.occurred_at,
                  payload: row.payload,
                } satisfies EventMessage),
              });
            }
          } while (rows.length === PAGE && alive);
          // Everything visible up to the ceiling was sent; the rest up to it is another Project's.
          if (rows.length < PAGE) last = later(last, ceiling);
        }
        if (sent === 0) {
          await stream.writeSSE({
            data: JSON.stringify({
              type: "heartbeat",
              occurred_at: deps.clock.now().toISOString(),
            } satisfies EventMessage),
          });
        }
        if (woken) continue;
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
    } finally {
      unsubscribe();
    }
  });
}
