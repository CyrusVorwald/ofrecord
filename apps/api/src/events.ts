import { type Listener, listen } from "@ofrecord/db/notify";
import type { Clock } from "@ofrecord/ports";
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
 * Server-sent events (docs/api-surface.md, REST conventions): cookie-authenticated, tenant-scoped
 * through row-level security, each message the row of `events` it announces and no `event:` name
 * so one listener receives them all. One connection per process listens on the Postgres channel
 * the service notifies on commit; each open stream is woken for its Organization and reads what it
 * has not sent yet. A heartbeat keeps the connection open, and a slower poll covers a missed wake.
 */
export const HEARTBEAT_MS = 15_000;
export const POLL_EVERY_TICKS = 4;
const PAGE = 500;

/** The stream's timing, injectable so a test can watch a heartbeat and the poll fallback. */
export interface StreamTiming {
  heartbeatMs: number;
  pollEveryTicks: number;
}

export interface EventHub {
  /** Wakes the streams of one Organization; the service's notification payload names it. */
  wake(organizationId: string): void;
  subscribe(organizationId: string, listener: () => void): () => void;
  close(): Promise<void>;
}

export function createEventHub(input: {
  databaseUrl: string;
  onError?: (e: unknown) => void;
}): EventHub {
  const subscribers = new Map<string, Set<() => void>>();
  const wake = (organizationId: string) => {
    for (const fn of subscribers.get(organizationId) ?? []) fn();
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
        if (parsed.success) wake(parsed.data.organization_id);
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
    return streamEvents(c, caller.session, { ...deps, timing });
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
  },
) {
  return streamSSE(c, async (stream) => {
    let alive = true;
    let woken = false;
    let wake: (() => void) | undefined;
    // A wake that lands while a read or write is in flight is kept, not lost.
    const unsubscribe = deps.hub.subscribe(session.organizationId, () => {
      woken = true;
      wake?.();
    });
    stream.onAbort(() => {
      alive = false;
      wake?.();
    });
    try {
      let last = await deps.service.events.newest(session);
      let ticks = 0;
      while (alive) {
        let sent = 0;
        if (woken || ticks % deps.timing.pollEveryTicks === 0) {
          woken = false;
          let rows: StoredEvent[];
          do {
            rows = await deps.service.events.after(session, last, PAGE);
            for (const row of rows) {
              last = row.id;
              sent += 1;
              await stream.writeSSE({
                id: row.id,
                data: JSON.stringify({
                  id: row.id,
                  type: row.type,
                  subject_id: row.subject_id,
                  case_id: row.case_id,
                  occurred_at:
                    row.occurred_at instanceof Date
                      ? row.occurred_at.toISOString()
                      : row.occurred_at,
                  payload: row.payload,
                }),
              });
            }
          } while (rows.length === PAGE && alive);
        }
        if (sent === 0) {
          await stream.writeSSE({
            data: JSON.stringify({
              type: "heartbeat",
              occurred_at: deps.clock.now().toISOString(),
            }),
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
