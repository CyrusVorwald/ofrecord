import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { ApiError } from "./api";
import {
  endingSaid,
  type Following,
  readAgainAt,
  type Scope,
  segmentsOf,
  splitEvents,
  startersFor,
  type Turn,
  useAsk,
  useAskStream,
  workedElsewhere,
  workedFor,
} from "./assistant";
import { watchConnectivity } from "./online";

describe("an answer's citations", () => {
  it("cuts the text at each span, numbering each cited run by its citation", () => {
    const text = "The quote is from Acme. Its total is 1,200.";
    expect(
      segmentsOf(text, [
        { start: 24, end: 43 },
        { start: 0, end: 23 },
      ]),
    ).toEqual([
      { text: "The quote is from Acme.", citation: 1 },
      { text: " ", citation: null },
      { text: "Its total is 1,200.", citation: 0 },
    ]);
  });

  it("leaves a span that overlaps another or falls outside the text uncited, never moved", () => {
    expect(
      segmentsOf("abcdef", [
        { start: 0, end: 4 },
        { start: 2, end: 5 },
        { start: 3, end: 99 },
      ]),
    ).toEqual([
      { text: "abcd", citation: 0 },
      { text: "ef", citation: null },
    ]);
    expect(segmentsOf("abc", [])).toEqual([{ text: "abc", citation: null }]);
  });
});

describe("the folded work log", () => {
  it("says how long the turn worked", () => {
    expect(workedFor(400)).toBe("Worked for under a second");
    expect(workedFor(1200)).toBe("Worked for 1 second");
    expect(workedFor(8000)).toBe("Worked for 8 seconds");
    expect(workedFor(300_000)).toBe("Worked for 5 minutes");
  });
});

describe("what the live region says once a followed turn ended", () => {
  const done = (status: string) => ({
    kind: "done" as const,
    data: {
      turns: [
        { role: "person", status: "completed" },
        { role: "assistant", status },
      ],
    },
  });
  it("says the assistant answered, stopped, or could not finish, as the stored answer ended", () => {
    expect(endingSaid(done("completed"))).toBe("The assistant answered");
    expect(endingSaid(done("stopped"))).toBe("Stopped");
    expect(endingSaid(done("failed"))).toBe("The assistant could not finish");
    expect(endingSaid({ kind: "done", data: {} })).toBe("The assistant answered");
  });
  it("says Stop as stopped, a refusal as no answer, and nothing before an end or for a lost turn", () => {
    expect(endingSaid({ kind: "stopped" })).toBe("Stopped");
    expect(
      endingSaid({
        kind: "error",
        error: new ApiError(429, {
          error: { code: "too_many_requests", message: "Wait.", request_id: null },
        }),
      }),
    ).toBe("The assistant could not answer");
    expect(endingSaid(null)).toBe("");
    expect(endingSaid({ kind: "forgotten", message: "Gone." })).toBe("");
    expect(endingSaid({ kind: "dropped" })).toBe("");
  });
});

describe("an answer still being worked that this tab does not follow", () => {
  const turn = (id: string, role: "person" | "assistant", status: string, text = "") =>
    ({ id, role, status, text }) as unknown as Turn;
  const following = (turnId?: string): Following => ({
    ...(turnId ? { turnId } : {}),
    asked: "Asked?",
    text: "",
    work: [],
    reconnecting: false,
  });
  it("names the newest running answer and the question it answers", () => {
    const turns = [
      turn("1", "person", "completed", "First?"),
      turn("2", "assistant", "completed"),
      turn("3", "person", "completed", "Second?"),
      turn("4", "assistant", "running"),
    ];
    expect(workedElsewhere(turns, null)).toEqual({ turnId: "4", asked: "Second?" });
  });
  it("names none while this tab follows a turn, or when none runs", () => {
    const turns = [turn("3", "person", "completed", "Second?"), turn("4", "assistant", "running")];
    expect(workedElsewhere(turns, following("4"))).toBeNull();
    expect(workedElsewhere(turns, following())).toBeNull();
    expect(workedElsewhere([turn("2", "assistant", "completed")], null)).toBeNull();
    expect(workedElsewhere(undefined, null)).toBeNull();
  });
});

describe("when the conversation is read again for an answer past its time", () => {
  const at = (created_at: string, status = "running") =>
    ({ status, created_at }) as unknown as Turn;
  const start = Date.parse("2026-11-07T12:00:00.000Z");
  it("reads it once the oldest answer still being worked is past its five minutes", () => {
    expect(
      readAgainAt([at("2026-11-07T12:01:00.000Z"), at("2026-11-07T12:00:00.000Z")], start),
    ).toBe(start + 5 * 60_000 + 1000);
  });
  it("reads it again ten seconds after a read that still found it worked, and never with none", () => {
    const late = start + 6 * 60_000;
    expect(readAgainAt([at("2026-11-07T12:00:00.000Z")], late)).toBe(late + 10_000);
    expect(readAgainAt([at("2026-11-07T12:00:00.000Z", "completed")], late)).toBeNull();
    expect(readAgainAt(undefined, late)).toBeNull();
  });
});

describe("a followed turn's events", () => {
  it("reads whole events and keeps what is left of the next for the next read", () => {
    const sent =
      'event: text\ndata: {"delta":"The "}\n\nevent: text\ndata: {"delta":"quote"}\n\nevent: wo';
    expect(splitEvents(sent)).toEqual({
      events: [
        { name: "text", data: { delta: "The " } },
        { name: "text", data: { delta: "quote" } },
      ],
      rest: "event: wo",
    });
  });
});

describe("the questions an empty conversation offers", () => {
  const onCase = { kind: "case", project_id: "p", case_id: "c" } as const;
  const open = { waitingOnYou: [] };

  it("asks what an open case still needs, and what to check where a step waits on the reader", () => {
    expect(startersFor(onCase, open)).toEqual([
      "Summarize this case.",
      "What does this case still need?",
    ]);
    expect(startersFor(onCase, { waitingOnYou: ["approval"] })).toEqual([
      "Summarize this case.",
      "What should I check before I decide?",
      "What does this case still need?",
    ]);
  });

  it("asks what was decided once the case ended, and offers only Summarize while the case is read", () => {
    expect(
      startersFor(onCase, {
        waitingOnYou: [],
        ended: { state: "approved", at: "2026-10-20T00:00:00Z" },
      }),
    ).toEqual(["Summarize this case.", "What was decided, and on what evidence?"]);
    expect(startersFor(onCase, undefined)).toEqual(["Summarize this case."]);
  });

  it("asks about a party's cases", () => {
    expect(startersFor({ kind: "party", record_id: "r" }, undefined)).toEqual([
      "Summarize this party's cases.",
      "Which of its cases are still open?",
    ]);
  });
});

describe("where a question is asked", () => {
  const [project, kase, record, conversation] = ["a1", "a2", "a3", "a4"].map(
    (end) => `0190a000-0000-7000-8000-0000000000${end}`,
  ) as [string, string, string, string];
  const onCase: Scope = { kind: "case", project_id: project, case_id: kase };
  const onRecord: Scope = { kind: "party", record_id: record };

  /** The body each ask sends, through `useAsk` and `useAskStream`, for a scope and conversation. */
  async function bodiesOf(scope: Scope, conversationId: string | undefined) {
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ error: { code: "refused", message: "No." } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const hooks = renderHook(
      () => ({ ask: useAsk(scope), stream: useAskStream(scope) }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    await act(async () => {
      await hooks.result.current.ask.mutateAsync({ text: "Why?", conversationId }).catch(() => {});
      await hooks.result.current.stream.ask("Why?", conversationId);
    });
    hooks.unmount();
    return sent;
  }

  it("names a conversation, else the case's or the record's scope", async () => {
    const byConversation = { conversation_id: conversation, text: "Why?" };
    expect(await bodiesOf(onCase, conversation)).toEqual([byConversation, byConversation]);
    const byCase = {
      scope: { kind: "case", project_id: project, case_id: kase },
      text: "Why?",
    };
    expect(await bodiesOf(onCase, undefined)).toEqual([byCase, byCase]);
    const byRecord = { scope: { kind: "party", record_id: record }, text: "Why?" };
    expect(await bodiesOf(onRecord, undefined)).toEqual([byRecord, byRecord]);
  });
});

describe("a followed turn's connection", () => {
  it("doubts the connection when the turn cannot be started, as any request does", async () => {
    // The app's watch on its connection, which asks the server once a request doubts it.
    const asked = vi.fn(async () => new Response(JSON.stringify({ ok: true })));
    const stop = watchConnectivity(asked as unknown as typeof fetch);
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new TypeError("Failed to fetch");
        }),
      );
      const queryClient = new QueryClient();
      const hooks = renderHook(
        () => useAskStream({ kind: "party", record_id: "0190a000-0000-7000-8000-0000000000a3" }),
        undefined,
        (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
      );
      await act(async () => {
        await hooks.result.current.ask("Why?", undefined);
      });
      hooks.unmount();
      await vi.waitFor(() => expect(asked).toHaveBeenCalledWith("/healthz", expect.anything()));
    } finally {
      stop();
    }
  });
});
