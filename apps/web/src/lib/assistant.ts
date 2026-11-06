import { API_VERSION_HEADER, newestApiVersion } from "@ofrecord/schemas/api-versions";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, apiFetch, type Input, type Output } from "./api";
import { counted } from "./format";
import { uuidv7 } from "./ids";
import { keys } from "./keys";
import { sessionOptions } from "./session";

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

/**
 * Asks the assistant in the scope's conversation, or a new one; once answered, the conversation
 * is read again and the reader's Drafts, which the turn may have made, are listed again.
 */
export function useAsk(scope: Scope) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ask: { text: string; conversationId?: string | undefined } & Task) => {
      const { text, conversationId, ...task } = ask;
      const where =
        conversationId !== undefined
          ? { conversation_id: conversationId }
          : scope.kind === "case"
            ? { scope_kind: "case" as const, project_id: scope.project_id, case_id: scope.case_id }
            : { scope_kind: "party" as const, record_id: scope.record_id };
      return apiFetch("ask-assistant", { ...where, ...task, text }, { idempotencyKey: uuidv7() });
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
  asked: string;
  text: string;
  work: string[];
  /** The connection dropped and the page is coming back to the turn. */
  reconnecting: boolean;
}

/** How a read of a turn's stream ended. */
type Ended =
  | { kind: "done"; data: unknown }
  | { kind: "error"; error: ApiError }
  | { kind: "stopped" }
  | { kind: "dropped" }
  | { kind: "forgotten"; message: string };

/**
 * The turn this tab is following under a name, kept so a reopened pane comes back to it: in this
 * tab's session storage, under a name with the Organization and the person, so the next person on
 * a shared computer never meets another's question (sweep web A-1).
 */
interface Kept {
  turnId: string;
  asked: string;
}
function readKept(name: string): Kept | null {
  try {
    const raw = window.sessionStorage.getItem(name);
    return raw ? (JSON.parse(raw) as Kept) : null;
  } catch {
    return null;
  }
}
function writeKept(name: string, kept: Kept | null) {
  try {
    if (kept) window.sessionStorage.setItem(name, JSON.stringify(kept));
    else window.sessionStorage.removeItem(name);
  } catch {}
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

/** Why a response is no stream of the turn: forgotten, or refused in the API's shape. */
async function refusalOf(response: Response): Promise<Ended | null> {
  if (response.status === 404) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    return { kind: "forgotten", message: body?.error?.message ?? forgotten };
  }
  if (response.ok && response.body) return null;
  const failure = await response.json().catch(() => null);
  return { kind: "error", error: new ApiError(response.status, failure ?? unreadable) };
}

/** Reads one response of a turn's stream to its end, or to its drop. */
async function readTurn(
  response: Response,
  on: { turn: (id: string) => void; heard: (event: StreamEvent) => void },
): Promise<Ended> {
  const refused = await refusalOf(response);
  if (refused) return refused;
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
  const response = await fetch(`/api/v1/conversations/turns/${at.id}/stream`, {
    headers: { ...headers, "last-event-id": String(at.lastId) },
    signal,
  }).catch(() => null);
  return response ? read(response) : { kind: "dropped" };
}

/** How long to wait before each attempt to come back to a dropped turn. */
const BACK_OFF_MS = [500, 1000, 2000, 4000, 8000, 15000];
const headers = { [API_VERSION_HEADER]: newestApiVersion };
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
 * nothing of it. `kept` names the turn in this browser; `settled` reads again what it changed.
 */
export function useTurnStream(kept: string, settled: () => Promise<unknown>) {
  const [following, setFollowing] = useState<Following | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [lost, setLost] = useState<Lost | null>(null);
  const reading = useRef<AbortController | null>(null);
  const turn = useRef<{ id: string; lastId: number } | null>(null);
  const stopped = useRef(false);

  const heard = (event: StreamEvent) => {
    if (event.id !== undefined && turn.current) turn.current.lastId = event.id;
    setFollowing((now) => (now ? { ...step(now, event), reconnecting: false } : now));
  };

  const read = (response: Response, asked: string) =>
    readTurn(response, {
      turn: (id) => {
        turn.current = { id, lastId: 0 };
        writeKept(kept, { turnId: id, asked });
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

  /** Follows a turn to its end, coming back after drops; what was stored, or null. */
  const settle = async (first: Ended, asked: string, signal: AbortSignal) => {
    const ended =
      first.kind === "dropped" && !signal.aborted ? await comeBack(asked, signal) : first;
    if (signal.aborted && !stopped.current) return null;
    turn.current = null;
    writeKept(kept, null);
    setFollowing(null);
    if (ended.kind === "error") setError(ended.error);
    if (ended.kind === "dropped") setError(new ApiError(0, dropped));
    // The server no longer follows it, as after a restart: the page says so, with the question.
    if (ended.kind === "forgotten") setLost({ asked, message: ended.message });
    await settled();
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
    setFollowing({ asked, text: "", work: [], reconnecting: false });
    return controller.signal;
  };

  /** Starts a turn at `url` with `body` and follows it to its end. */
  const start = async (url: string, body: object, asked: string): Promise<unknown> => {
    const signal = begin(asked);
    const response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }).catch(() => null);
    return settle(response ? await read(response, asked) : { kind: "dropped" }, asked, signal);
  };

  // A turn this tab was following when the pane closed is come back to on reopening.
  const comeBackTo = useEffectEvent((name: string) => {
    const was = readKept(name);
    if (!was) return;
    const signal = begin(was.asked);
    turn.current = { id: was.turnId, lastId: 0 };
    void settle({ kind: "dropped" }, was.asked, signal);
  });
  useEffect(() => {
    comeBackTo(kept);
    // Leaving drops the connection; the turn runs on, and a return comes back to it.
    return () => reading.current?.abort();
  }, [kept]);

  /** Stops the turn on purpose: the server keeps nothing of it. */
  const stop = () => {
    const at = turn.current;
    stopped.current = true;
    if (at)
      void fetch(`/api/v1/conversations/turns/${at.id}/stop`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: "{}",
      }).catch(() => undefined);
    turn.current = null;
    writeKept(kept, null);
    reading.current?.abort();
    setFollowing(null);
  };
  return { start, following, error, lost, stop };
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
  // Whose it is, from the session the shell has read; never a read of its own.
  const who = useQuery({ ...sessionOptions, enabled: false }).data;
  const owner = who ? `${who.organization.id}:${who.actor.id}` : "";
  const turn = useTurnStream(
    `ofrecord.assistant.turn:${owner}:${scope.kind === "case" ? scope.case_id : scope.record_id}`,
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.conversations(scopeParams(scope)) }),
        queryClient.invalidateQueries({ queryKey: keys.everyDraft() }),
      ]),
  );
  const ask = async (text: string, conversationId: string | undefined): Promise<Asked | null> => {
    const where =
      conversationId !== undefined
        ? { conversation_id: conversationId }
        : scope.kind === "case"
          ? { scope_kind: "case", project_id: scope.project_id, case_id: scope.case_id }
          : { scope_kind: "party", record_id: scope.record_id };
    return (await turn.start(
      "/api/v1/conversations/ask/stream",
      { ...where, text },
      text,
    )) as Asked | null;
  };
  return { ask, following: turn.following, error: turn.error, lost: turn.lost, stop: turn.stop };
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

const unreadable = {
  error: {
    code: "unreadable" as const,
    message: "The answer stopped before it finished. Try again.",
    request_id: null,
  },
};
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
