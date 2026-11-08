import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, apiFetch, apiStream, type Input, type Output, streams } from "./api";
import { counted } from "./format";
import { uuidv7 } from "./ids";
import { keys, readFreshness } from "./keys";
import { remembered } from "./remembered";
import { useKnownSession } from "./session";

// The assistant (ADR 0013, section 2; docs/client/assistant.md, The assistant): asked from the
// reader's own page, answered by the server, which reads and acts as the reader. Nothing here is
// optimistic: a question shows as asked only once the server answered it, with "Asking" until then.

type Asked = Output<"ask-assistant">;
export type Turn = Asked["turns"][number];
export type Citation = Turn["citations"][number];
export type CitedSource = Citation["sources"][number];
export type Scope =
  | { kind: "case"; project_id: string; case_id: string }
  | { kind: "party"; record_id: string };

/** Whether this deployment serves the assistant: a text completion adapter is selected. */
export const metaOptions = () =>
  queryOptions({
    queryKey: keys.meta(),
    queryFn: ({ signal }) => apiFetch("get-meta", {}, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
  });
export const useAssistantAvailable = () =>
  useQuery({ ...metaOptions(), select: (m) => m.features.assistant }).data;

const scopeParams = (scope: Scope) =>
  scope.kind === "case" ? { case_id: scope.case_id } : { record_id: scope.record_id };

/** The reader's newest conversation about the scope, with its turns, or none yet. */
export const latestConversation = (scope: Scope) =>
  queryOptions({
    queryKey: keys.conversations(scopeParams(scope)),
    staleTime: readFreshness.conversations.ms,
    queryFn: async ({ signal }) => {
      const listed = await apiFetch(
        "list-conversations",
        { ...scopeParams(scope), limit: 1 },
        { signal },
      );
      const newest = listed.items[0];
      return newest
        ? apiFetch("get-conversation", { conversation_id: newest.id }, { signal })
        : null;
    },
  });

/** The fields `ask-assistant` takes beside the words: a fixed task and what it is about. */
export type Task = Pick<
  Input<"ask-assistant">,
  "task" | "requirement_id" | "outcome" | "page_id" | "block_id" | "action"
>;

/** Where a question is asked: the conversation named, else a new one about the case or the record. */
const askWhere = (scope: Scope, conversationId: string | undefined) =>
  conversationId !== undefined
    ? { conversation_id: conversationId }
    : scope.kind === "case"
      ? { scope_kind: "case" as const, project_id: scope.project_id, case_id: scope.case_id }
      : { scope_kind: "party" as const, record_id: scope.record_id };

/**
 * Asks the assistant in the scope's conversation, or a new one; once answered, the conversation
 * is read again and the reader's Drafts, which the turn may have made, are listed again.
 */
export function useAsk(scope: Scope) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ask: { text: string; conversationId?: string | undefined } & Task) => {
      const { text, conversationId, ...task } = ask;
      return apiFetch(
        "ask-assistant",
        { ...askWhere(scope, conversationId), ...task, text },
        { idempotencyKey: uuidv7() },
      );
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.conversations(scopeParams(scope)) }),
        queryClient.invalidateQueries({ queryKey: keys.everyDraft() }),
      ]);
    },
  });
}

/** A run of the answer's text, cited by the citation at `citation` or by none. */
export interface Segment {
  text: string;
  citation: number | null;
}

/**
 * The answer's text cut at its citations' spans, in order, each cited run numbered by its
 * citation; spans that overlap or fall outside the text are left uncited, never moved.
 */
export function segmentsOf(
  text: string,
  citations: readonly Pick<Citation, "start" | "end">[],
): Segment[] {
  const order = citations
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c.start >= 0 && c.end <= text.length && c.end > c.start)
    .sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let at = 0;
  for (const c of order) {
    if (c.start < at) continue;
    if (c.start > at) out.push({ text: text.slice(at, c.start), citation: null });
    out.push({ text: text.slice(c.start, c.end), citation: c.index });
    at = c.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), citation: null });
  return out;
}

/** "Worked for 8 seconds", "Worked for 1 second", or "Worked for under a second". */
export function workedFor(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "Worked for under a second";
  if (seconds < 120) return `Worked for ${counted(seconds, "second")}`;
  return `Worked for ${Math.round(seconds / 60)} minutes`;
}

/** One server-sent event of a followed turn: its name, parsed data, and sequence when it has one. */
interface StreamEvent {
  name: string;
  data: unknown;
  id?: number;
}

/**
 * Splits what a stream has sent so far into whole events and what is left of the next one, as the
 * server writes them (`event:`, `id:`, and `data:` lines, a blank line after each).
 */
export function splitEvents(buffer: string): { events: StreamEvent[]; rest: string } {
  const chunks = buffer.split("\n\n");
  const rest = chunks.pop() ?? "";
  const events = chunks.flatMap((chunk) => {
    const name = /^event: ?(.*)$/m.exec(chunk)?.[1];
    const data = /^data: ?(.*)$/m.exec(chunk)?.[1];
    const id = /^id: ?(\d+)$/m.exec(chunk)?.[1];
    if (!name || data === undefined) return [];
    return [{ name, data: JSON.parse(data) as unknown, ...(id ? { id: Number(id) } : {}) }];
  });
  return { events, rest };
}

/** What a followed turn shows while it is worked: the question, the text so far, the reads so far. */
export interface Following {
  /** The turn's id, once the server names it: the answer it stores, drawn here in its place. */
  turnId?: string;
  asked: string;
  text: string;
  work: string[];
  /** The connection dropped and the page is coming back to the turn. */
  reconnecting: boolean;
}

/** How a read of a turn's stream ended. */
export type Ended =
  | { kind: "done"; data: unknown }
  | { kind: "error"; error: ApiError }
  | { kind: "stopped" }
  | { kind: "dropped" }
  | { kind: "forgotten"; message: string };

/**
 * The turn this tab is following, kept so a reopened pane comes back to it: in this tab alone,
 * for the reader alone (remembered.ts), so the next person on a shared computer never meets
 * another's question (sweep web A-1).
 */
interface Followed {
  turnId: string;
  asked: string;
}

/** How an event ends a turn, or null for one that does not. */
function endOf(event: StreamEvent): Ended | null {
  if (event.name === "done") return { kind: "done", data: event.data };
  // The server's error response, with its status, so a refusal reads as any other (A8).
  if (event.name === "error") {
    const failure = event.data as { status?: number } & ConstructorParameters<typeof ApiError>[1];
    return { kind: "error", error: new ApiError(failure.status ?? 400, failure) };
  }
  if (event.name === "stopped") return { kind: "stopped" };
  return null;
}

/**
 * Why a turn's stream did not open: forgotten, for a turn the server no longer follows; a drop, for
 * a request that never reached it or was aborted; else the server's refusal.
 */
function unopened(error: unknown): Ended {
  if (!(error instanceof ApiError) || error.code === "network") return { kind: "dropped" };
  if (error.status === 404)
    return { kind: "forgotten", message: error.code === "unreadable" ? forgotten : error.message };
  return { kind: "error", error };
}

/** Reads one response of a turn's stream to its end, or to its drop. */
async function readTurn(
  response: Response,
  on: { turn: (id: string) => void; heard: (event: StreamEvent) => void },
): Promise<Ended> {
  const reader = (response.body as ReadableStream<Uint8Array<ArrayBuffer>>)
    .pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return { kind: "dropped" };
      const split = splitEvents(buffer + value);
      buffer = split.rest;
      for (const event of split.events) {
        const ended = endOf(event);
        if (ended) return ended;
        if (event.name === "turn") on.turn((event.data as { turn_id: string }).turn_id);
        else on.heard(event);
      }
    }
  } catch {
    return { kind: "dropped" };
  }
}

/** One attempt to come back to a turn from the last event heard; a failed request is a drop. */
async function reattach(
  at: { id: string; lastId: number } | null,
  signal: AbortSignal,
  read: (response: Response) => Promise<Ended>,
): Promise<Ended> {
  if (!at || signal.aborted) return { kind: "stopped" };
  return apiStream(streams.turn(at.id), { lastEventId: at.lastId, signal }).then(read, unopened);
}

/** How long to wait before each attempt to come back to a dropped turn. */
const BACK_OFF_MS = [500, 1000, 2000, 4000, 8000, 15000];
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Follows a turn of the assistant as the server works it (docs/api-surface.md, The assistant): the
 * reads and the text as they come, then what the server stored, which replaces them; nothing of the
 * record shows before the server kept it. A dropped connection (a network blip, a closed pane or
 * tab, a closed lid) leaves the turn running on the server: the page comes back to it by its id from
 * the last event heard, with back-off and whenever the page opens again, as Claude comes back to a
 * completion that outlived its connection. Only Stop ends a turn early, and then the server keeps
 * what its current round streamed and what it did, with a sentence saying it was stopped. `name`
 * and `scope` name the turn kept in this tab; `settled` reads again what it changed.
 */
export function useTurnStream(
  name: "assistant.turn" | "brief.turn",
  scope: string,
  settled: () => Promise<unknown>,
) {
  const kept = remembered<Followed>(useKnownSession(), name, { tab: true, scope });
  const key = kept.key;
  const [following, setFollowing] = useState<Following | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [lost, setLost] = useState<Lost | null>(null);
  const [ended, setEnded] = useState<Ended | null>(null);
  const reading = useRef<AbortController | null>(null);
  const turn = useRef<{ id: string; lastId: number } | null>(null);
  const stopped = useRef(false);
  /** Every turn this tab has followed, so none is followed again after it ended. */
  const seen = useRef(new Set<string>());

  const heard = (event: StreamEvent) => {
    if (event.id !== undefined && turn.current) turn.current.lastId = event.id;
    setFollowing((now) => (now ? { ...step(now, event), reconnecting: false } : now));
  };

  const read = (response: Response, asked: string) =>
    readTurn(response, {
      turn: (id) => {
        seen.current.add(id);
        turn.current = { id, lastId: 0 };
        kept.set({ turnId: id, asked });
        setFollowing((now) => (now ? { ...now, turnId: id } : now));
      },
      heard,
    });

  /** Comes back to the turn after a drop, with back-off, until it ends or is forgotten. */
  const comeBack = async (asked: string, signal: AbortSignal): Promise<Ended> => {
    for (const wait of BACK_OFF_MS) {
      if (signal.aborted || stopped.current || !turn.current) return { kind: "stopped" };
      setFollowing((now) => (now ? { ...now, reconnecting: true } : now));
      await pause(wait, signal);
      const ended = await reattach(turn.current, signal, (response) => read(response, asked));
      if (ended.kind !== "dropped") return ended;
    }
    return { kind: "dropped" };
  };

  /** Says how a turn ended where it did not end well: refused, dropped, or no longer followed. */
  const tell = (ended: Ended, asked: string) => {
    if (ended.kind === "error") setError(ended.error);
    if (ended.kind === "dropped") setError(new ApiError(0, dropped));
    // The server no longer follows it, as after a restart: the page says so, with the question.
    if (ended.kind === "forgotten") setLost({ asked, message: ended.message });
  };

  /** Follows a turn to its end, coming back after drops; what was stored, or null. */
  const settle = async (first: Ended, asked: string, signal: AbortSignal) => {
    const read =
      first.kind === "dropped" && !signal.aborted ? await comeBack(asked, signal) : first;
    if (signal.aborted && !stopped.current) return null;
    // Stopped on purpose, the read's own abort is no dropped connection.
    const ended: Ended = stopped.current ? { kind: "stopped" } : read;
    turn.current = null;
    kept.remove();
    // The conversation is read again before the followed turn gives way to it, so the stored
    // answer takes its place at once, never a stale copy of it still being worked.
    await settled();
    setFollowing(null);
    setEnded(ended);
    tell(ended, asked);
    return ended.kind === "done" ? ended.data : null;
  };

  /** Starts following, a new read's own signal, which leaving the page aborts. */
  const begin = (asked: string) => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    stopped.current = false;
    setError(null);
    setLost(null);
    setEnded(null);
    setFollowing({ asked, text: "", work: [], reconnecting: false });
    return controller.signal;
  };

  /** Starts a turn at `path` (`streams`) with `body` and follows it to its end. */
  const start = async (path: string, body: object, asked: string): Promise<unknown> => {
    const signal = begin(asked);
    const first = await apiStream(path, { body, signal }).then(
      (response) => read(response, asked),
      unopened,
    );
    return settle(first, asked, signal);
  };

  /**
   * Follows a turn already running on the server to its end, from its first event: one this tab
   * was following when the pane closed, or one the conversation holds as still being worked.
   */
  const follow = (turnId: string, asked: string) => {
    seen.current.add(turnId);
    const signal = begin(asked);
    turn.current = { id: turnId, lastId: 0 };
    kept.set({ turnId, asked });
    setFollowing((now) => (now ? { ...now, turnId } : now));
    void settle({ kind: "dropped" }, asked, signal);
  };

  // A turn this tab was following when the pane closed is come back to on reopening.
  const comeBackTo = useEffectEvent(() => {
    const was = kept.get();
    if (was) follow(was.turnId, was.asked);
  });
  useEffect(() => {
    if (key) comeBackTo();
    // Leaving drops the connection; the turn runs on, and a return comes back to it.
    return () => reading.current?.abort();
  }, [key]);

  /** Stops the turn on purpose: the server keeps what it had, saying it was stopped. */
  const stop = () => {
    const at = turn.current;
    stopped.current = true;
    if (at) void apiStream(streams.stop(at.id), { body: {} }).catch(() => undefined);
    turn.current = null;
    kept.remove();
    reading.current?.abort();
    setFollowing(null);
  };
  /** Follows a turn the conversation holds as still being worked, unless this tab followed it. */
  const followOnce = (turnId: string, asked: string) => {
    if (!seen.current.has(turnId)) follow(turnId, asked);
  };
  /** Whether this tab followed the turn, which then ended here or was no longer followed. */
  const followed = (turnId: string) => seen.current.has(turnId);
  return { start, followOnce, followed, following, ended, error, lost, stop };
}

/**
 * A turn the server no longer follows when the page came back to it, as after OfRecord restarted
 * mid-answer: the question asked, and the server's sentence. The page puts the question back in
 * the box when the conversation does not hold it, as Claude keeps a failed message to send again.
 */
export interface Lost {
  asked: string;
  message: string;
}

/** Asks the assistant in a conversation about a scope, followed as it is worked. */
export function useAskStream(scope: Scope) {
  const queryClient = useQueryClient();
  const turn = useTurnStream(
    "assistant.turn",
    scope.kind === "case" ? scope.case_id : scope.record_id,
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.conversations(scopeParams(scope)) }),
        queryClient.invalidateQueries({ queryKey: keys.everyDraft() }),
      ]),
  );
  const ask = async (text: string, conversationId: string | undefined): Promise<Asked | null> => {
    return (await turn.start(
      streams.ask(),
      { ...askWhere(scope, conversationId), text },
      text,
    )) as Asked | null;
  };
  return {
    ask,
    followOnce: turn.followOnce,
    followed: turn.followed,
    following: turn.following,
    ended: turn.ended,
    error: turn.error,
    lost: turn.lost,
    stop: turn.stop,
  };
}

/** The followed turn after one event: a new round starts its text again; a snapshot is the turn as it stands. */
function step(now: Following, event: StreamEvent): Following {
  const data = event.data as { delta?: string; sentence?: string; text?: string; work?: string[] };
  if (event.name === "snapshot") return { ...now, text: data.text ?? "", work: data.work ?? [] };
  if (event.name === "round") return { ...now, text: "" };
  if (event.name === "text") return { ...now, text: now.text + (data.delta ?? "") };
  if (event.name === "work") return { ...now, work: [...now.work, data.sentence ?? ""] };
  return now;
}

/**
 * What the live region says once a followed turn ended (quality web f-3): that the assistant
 * answered, stopped, could not finish, or could not answer, a refusal's own words being the
 * alert's; nothing for a turn no longer followed, whose alert says so.
 */
export function endingSaid(ended: Ended | null): string {
  if (!ended) return "";
  if (ended.kind === "stopped") return "Stopped";
  if (ended.kind === "error") return "The assistant could not answer";
  if (ended.kind !== "done") return "";
  const answer = (ended.data as Partial<Asked> | null)?.turns?.find((t) => t.role === "assistant");
  if (answer?.status === "stopped") return "Stopped";
  if (answer?.status === "failed") return "The assistant could not finish";
  return "The assistant answered";
}

/**
 * The answer the conversation holds as still being worked that this tab is not following, as one
 * asked in another tab or whose stream this tab lost, with the question it answers (quality F-1).
 */
export function workedElsewhere(
  turns: readonly Turn[] | undefined,
  following: Following | null,
): { turnId: string; asked: string } | null {
  if (!turns || following) return null;
  const at = turns.findLastIndex((t) => t.status === "running");
  const asked = turns[at - 1];
  return at >= 0
    ? { turnId: turns[at]?.id as string, asked: asked?.role === "person" ? asked.text : "" }
    : null;
}

/** When the server reads an answer still running as failed: its takeover, five minutes, and a second. */
const CUT_OFF_MS = 5 * 60_000 + 1000;
/** The least time between two reads of the conversation for an answer past its time. */
const READ_AGAIN_FLOOR_MS = 10_000;

/**
 * When to read the conversation again for the answers it holds as still being worked: once the
 * oldest is past its time, when the server reads it failed, and never within a while of the last
 * read, so a browser whose clock runs behind the server's, or a read that failed, reads it again
 * (quality F-1). Null while none is being worked.
 */
export function readAgainAt(turns: readonly Turn[] | undefined, readAt: number): number | null {
  const cutOff = turns
    ?.filter((t) => t.status === "running")
    .map((t) => Date.parse(t.created_at) + CUT_OFF_MS)
    .sort((a, b) => a - b)[0];
  return cutOff === undefined ? null : Math.max(cutOff, readAt + READ_AGAIN_FLOOR_MS);
}

const forgotten =
  "That answer is no longer being followed. If it is not in the conversation, ask again.";
const dropped = {
  error: {
    code: "network" as const,
    message: "The connection dropped. The answer shows here once it is ready.",
    request_id: null,
  },
};

/** What a starter reads of a case: whether it ended, and whether a step waits on the reader. */
type CaseState = Pick<Output<"get-case">["evaluation"], "ended" | "waitingOnYou">;

/**
 * The questions an empty conversation offers (wave 7, CMP-11), as GitHub's Copilot opens an issue
 * with "Summarize", "Main points", and "Next steps": at most three, from what the reader sees of
 * the case now, each a whole question that fills the box and is never sent by itself (AS-1).
 */
export function startersFor(scope: Scope, state: CaseState | undefined): string[] {
  if (scope.kind === "party")
    return ["Summarize this party's cases.", "Which of its cases are still open?"];
  if (!state) return ["Summarize this case."];
  if (state.ended) return ["Summarize this case.", "What was decided, and on what evidence?"];
  return [
    "Summarize this case.",
    ...(state.waitingOnYou.length ? ["What should I check before I decide?"] : []),
    "What does this case still need?",
  ];
}
