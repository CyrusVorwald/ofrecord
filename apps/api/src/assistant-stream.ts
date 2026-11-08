import { uuidv7 } from "@ofrecord/db/ids";
import type { CallerContext, Service, TurnEvent } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { type SSEStreamingApi, streamSSE } from "hono/streaming";
import { apiCallerFrom, badTokenResponse } from "./app-caller.ts";
import {
  apiErrorOf,
  type Caller,
  errorBodyOf,
  errorResponse,
  logFailure,
  notSignedIn,
} from "./caller.ts";
import { API_BASE, bodyInput } from "./router.ts";

/**
 * The assistant's turn, followed as it is worked and recoverable after a dropped connection
 * (docs/api-surface.md, The assistant). Claude finishes a completion on its server whatever the
 * client does and lets a client that comes back poll `completion_status` until it settles, then
 * read the conversation; an SSE stream resumes by `Last-Event-ID`. Both are taken: the turn runs
 * apart from the request that started it, its events kept in a short buffer with sequence numbers,
 * so a closed tab, a network blip, or a closed lid leaves it running to its normal limits and
 * storing its checked answer once; a client reattaches by the turn's id with `Last-Event-ID` and
 * hears what it missed (or, past the buffer, the turn as it stands), and one that comes back after
 * the turn ended hears its end, or, once the turn is forgotten, reads the conversation, where the
 * turn is stored as it runs, under the id this stream named it by (quality F-1). Only an explicit
 * Stop ends a turn early, and then the turn is kept with what it streamed and what it did, as Claude
 * keeps a stopped answer; a brief stopped on purpose is not kept. The request's `Idempotency-Key`
 * goes with the turn, so a second request with it while the turn runs is answered `in_flight`, and
 * once it ended, its stored answer.
 */

/** Each followed turn's events kept for a reattaching client, at most. */
const BUFFERED_EVENTS = 500;
/** How long an ended turn is kept for a client coming back to hear its end. */
const KEPT_AFTER_END_MS = 10 * 60_000;

type Sent = { seq: number; name: string; data: unknown };
type Final = { name: "done" | "error" | "stopped"; data: unknown };

/** How a turn ends for its listeners when the process shuts down: the body a 503 would carry. */
const restarting: Final = {
  name: "error",
  data: {
    status: 503,
    error: { code: "unavailable", message: "OfRecord is restarting. Ask again.", request_id: null },
  },
};

/** One turn being worked, or lately ended, and who may follow it. */
interface Turn {
  id: string;
  organizationId: string;
  actorId: string;
  seq: number;
  buffer: Sent[];
  /** The turn as it stands, for a client that missed more than the buffer holds. */
  now: { text: string; work: string[] };
  final: Final | null;
  stop: AbortController;
  listeners: Set<(event: Sent | Final) => void>;
}

/** The turns this process is working; one process serves the API (ADR 0004). */
export class TurnHub {
  private readonly turns = new Map<string, Turn>();
  /** Each running turn's work, settled however it ends, for `close` to wait on. */
  private readonly working = new Set<Promise<void>>();
  private closing = false;

  /** Starts a turn apart from any request: it runs to its end, or to an explicit Stop. */
  start(
    service: Pick<Service, "execute">,
    caller: CallerContext,
    operation: "ask-assistant" | "draft-case-brief",
    input: unknown,
  ): Turn {
    const turn: Turn = {
      id: uuidv7(),
      organizationId: caller.session.organizationId,
      actorId: caller.actor.id,
      seq: 0,
      buffer: [],
      now: { text: "", work: [] },
      final: null,
      stop: new AbortController(),
      listeners: new Set(),
    };
    this.turns.set(turn.id, turn);
    // A process shutting down starts nothing it would have to cut short.
    if (this.closing) {
      this.end(turn, restarting);
      return turn;
    }
    const emit = (event: TurnEvent) => this.record(turn, event);
    // The stored turn takes this turn's id, so a client that lost the stream finds it by that id.
    const stream = { emit, signal: turn.stop.signal, turnId: turn.id };
    const work = service.execute(operation, { ...caller, stream }, input).then(
      // A turn stopped on purpose that the service kept ends `stopped`, carrying what it kept.
      ({ body }) =>
        this.end(turn, { name: turn.stop.signal.aborted ? "stopped" : "done", data: body }),
      (error) => {
        if (turn.stop.signal.aborted) return this.end(turn, { name: "stopped", data: {} });
        const failure = apiErrorOf(error);
        logFailure(`assistant turn ${turn.id}`, error);
        // The error response's own body, with its status, so the page reads it as any refusal.
        this.end(turn, {
          name: "error",
          data: { status: failure.status, ...errorBodyOf(failure, null) },
        });
      },
    );
    this.working.add(work);
    void work.finally(() => this.working.delete(work));
    return turn;
  }

  /**
   * The process is going away (quality api A-4): every running turn is stopped, so the service
   * keeps what it did as a stopped turn, and every client following one hears it end now rather
   * than holding the server's close open. Answers once each stopped turn's work has settled, so
   * its write lands before the database pool closes.
   */
  async close(): Promise<void> {
    this.closing = true;
    for (const turn of this.turns.values()) {
      if (turn.final !== null) continue;
      this.end(turn, restarting);
      turn.stop.abort();
    }
    await Promise.allSettled(this.working);
  }

  private record(turn: Turn, event: TurnEvent) {
    if (event.type === "round") turn.now.text = "";
    if (event.type === "text") turn.now.text += event.delta;
    if (event.type === "work") turn.now.work.push(event.sentence);
    const sent: Sent = { seq: ++turn.seq, name: event.type, data: event };
    turn.buffer.push(sent);
    if (turn.buffer.length > BUFFERED_EVENTS) turn.buffer.shift();
    for (const hear of turn.listeners) hear(sent);
  }

  /**
   * Ends a turn and forgets it `KEPT_AFTER_END_MS` later, by its own timer, so an ended turn's text
   * never outlives its minutes when no other turn comes (runtime audit R2-15). The timer forgets
   * only this turn, never another kept under its id.
   */
  private end(turn: Turn, final: Final) {
    // A turn ended by the process's close settles later; its listeners already heard its end.
    if (turn.final !== null) return;
    turn.final = final;
    for (const hear of turn.listeners) hear(final);
    turn.listeners.clear();
    setTimeout(() => {
      if (this.turns.get(turn.id) === turn) this.turns.delete(turn.id);
    }, KEPT_AFTER_END_MS).unref();
  }

  /** The turn, to the person who started it alone, in their Organization; else none. */
  find(id: string, caller: CallerContext): Turn | null {
    const turn = this.turns.get(id);
    return turn &&
      turn.actorId === caller.actor.id &&
      turn.organizationId === caller.session.organizationId
      ? turn
      : null;
  }

  /** Stops a running turn: the service keeps what it did so far, and a brief nothing. */
  stop(turn: Turn): void {
    if (turn.final === null) turn.stop.abort();
  }
}

type Named = { name: string; data: unknown };
const write = (stream: SSEStreamingApi, event: Named, id?: number) =>
  stream.writeSSE({
    event: event.name,
    data: JSON.stringify(event.data),
    ...(id !== undefined ? { id: String(id) } : {}),
  });

/**
 * Relays a turn from after `after`: what the buffer still holds of what came since, or past it the
 * turn as it stands (`snapshot`), then each event as it comes, then its end. A closed response
 * leaves the turn running.
 */
async function relay(stream: SSEStreamingApi, turn: Turn, after: number): Promise<void> {
  const oldest = turn.buffer[0]?.seq ?? turn.seq + 1;
  if (after < oldest - 1 && turn.seq > after)
    await write(stream, { name: "snapshot", data: { ...turn.now } }, turn.seq);
  else for (const e of turn.buffer) if (e.seq > after) await write(stream, e, e.seq);
  if (turn.final) return void (await write(stream, turn.final));
  await new Promise<void>((resolve) => {
    // Written one after another, the end last, before the response closes.
    let written = Promise.resolve();
    const hear = (event: Sent | Final) => {
      written = written.then(() => write(stream, event, "seq" in event ? event.seq : undefined));
      if (!("seq" in event)) void written.then(resolve, resolve);
    };
    turn.listeners.add(hear);
    stream.onAbort(() => {
      turn.listeners.delete(hear);
      resolve();
    });
  });
}

/**
 * Runs a stream's work, logging a failure as every other is, never by Hono's raw console.error,
 * whose own error handler would write the message to the client (quality api A-24).
 */
async function logged(c: Context, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logFailure(String(c.get("requestId")), error);
  }
}

/** The point a reattaching client heard up to: `Last-Event-ID`, or `?after=`. */
const heardUpTo = (c: Context) => {
  const n = Number(c.req.header("last-event-id") ?? c.req.query("after") ?? 0);
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

const unknownTurn = {
  status: 404,
  code: "not_found",
  message: "That answer is no longer being followed. If it is not in the conversation, ask again.",
} as const;

/** Binds the assistant's streaming routes; answers their hub, which the app closes on shutdown. */
export function bindAssistantStream(
  app: Hono<Env>,
  service: Service,
  publicUrl: string,
  hub = new TurnHub(),
): TurnHub {
  /** The person signed in, or the refusal: a token that no longer works is told so (A-25). */
  const signedIn = async (c: Context): Promise<Caller | Response> => {
    const caller = await apiCallerFrom(c, { service, publicUrl });
    if (caller === "bad_token") return badTokenResponse(c);
    return caller ?? errorResponse(c, notSignedIn());
  };

  /** Starts `operation` as a followed turn; its first event names it, so a client can come back. */
  const follow =
    (
      operation: "ask-assistant" | "draft-case-brief",
      inputOf: (c: Context, body: object) => object,
    ) =>
    async (c: Context) => {
      const caller = await signedIn(c);
      if (caller instanceof Response) return caller;
      let body: Record<string, unknown>;
      try {
        body = await bodyInput(c);
      } catch (error) {
        return errorResponse(c, apiErrorOf(error));
      }
      // The request's key, as the router reads it, keys the turn's stored run (quality F-1).
      const idempotencyKey = c.req.header("idempotency-key");
      const turn = hub.start(
        service,
        idempotencyKey ? { ...caller, idempotencyKey } : caller,
        operation,
        inputOf(c, body),
      );
      return streamSSE(c, (stream) =>
        logged(c, async () => {
          await write(stream, { name: "turn", data: { turn_id: turn.id } }, 0);
          await relay(stream, turn, 0);
        }),
      );
    };

  app.post(
    `${API_BASE}/conversations/ask/stream`,
    follow("ask-assistant", (_c, body) => body),
  );
  // The case brief, written as it is drafted (wave 6, slice E), on the same turns as an answer.
  app.post(
    `${API_BASE}/projects/:project_id/cases/:case_id/briefs/stream`,
    follow("draft-case-brief", (c, body) => ({
      ...body,
      project_id: c.req.param("project_id"),
      case_id: c.req.param("case_id"),
    })),
  );

  /** The turn the path names, for the person signed in who started it; else the refusal. */
  const named = async (c: Context): Promise<Turn | Response> => {
    const caller = await signedIn(c);
    if (caller instanceof Response) return caller;
    return hub.find(c.req.param("turnId") ?? "", caller) ?? errorResponse(c, unknownTurn);
  };

  // Comes back to a turn: what was missed since `Last-Event-ID`, then the rest, then its end.
  app.get(`${API_BASE}/conversations/turns/:turnId/stream`, async (c) => {
    const turn = await named(c);
    if (turn instanceof Response) return turn;
    const after = heardUpTo(c);
    return streamSSE(c, (stream) => logged(c, () => relay(stream, turn, after)));
  });

  // Stops a turn on purpose: the only way one ends early, kept with what it did so far.
  app.post(`${API_BASE}/conversations/turns/:turnId/stop`, async (c) => {
    const turn = await named(c);
    if (turn instanceof Response) return turn;
    hub.stop(turn);
    return c.json(
      { turn_id: turn.id, stopped: turn.final === null || turn.final.name === "stopped" },
      202,
    );
  });
  return hub;
}
