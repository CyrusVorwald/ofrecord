import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseDetail,
  CASE_ID as caseId,
  commandResult,
  failure,
  json,
  PROJECT_ID as projectId,
} from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { assignmentRow, decideDraft } from "../testing/stories";
import type { DraftDetail } from "./act-drafts";
import { type LostRace, useDecideOrDraft } from "./draft-decision";
import { keys } from "./keys";
import { hold, replicaOf } from "./replica";
import { workList } from "./tables";
import { workParams } from "./work";

// The drafted Outcome pressed on the decision panel sends the Draft as the reader: their edit kept
// on the Draft first, with who wrote which words, then the send against the version shown.

const draft = decideDraft("0190a000-0000-7000-8000-0000000000d1");
const sentAnswer = () =>
  json(200, { draft: { ...draft, status: "sent" }, result: commandResult(caseDetail()) });

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
/** Answers each request in turn. */
const answers = (...queue: (Response | Error)[]) => {
  fetch = vi.fn(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("No answer left for this request.");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetch);
};
/** Each request sent: its method, its path under the API's root, and its body. */
const requests = () =>
  (fetch.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
    method: init.method,
    path: new URL(url, "http://localhost").pathname.replace(/^\/api\/v\d+/, ""),
    body: JSON.parse(String(init.body)),
  }));

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const decide = (onLost?: (lost: LostRace) => void) =>
  renderHook(
    (shownDraft: DraftDetail) => useDecideOrDraft({ projectId, caseId }, shownDraft, onLost),
    draft,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
type Decide = ReturnType<typeof decide>["result"];
const press = (result: Decide, rationale: string) =>
  act(async () => {
    await result.current.send(
      { requirement_id: "budget", outcome: "Approve", rationale },
      { expectedVersion: 3 },
    );
    // React Query tells the hook on the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const shown = (rationale: string) => ({
  project_id: projectId,
  case_id: caseId,
  requirement_id: "budget",
  outcome: "Approve",
  rationale,
});

describe("useDecideOrDraft", () => {
  it("keeps an edited reason on the Draft, with who wrote which words, then sends the Draft", async () => {
    answers(json(200, draft), sentAnswer());
    const { result } = decide();
    const edited = "Within budget, and checked.";
    await press(result, edited);
    // The model's "Within budget" and full stop kept, the reader's ", and checked" between them.
    const spans = [
      { start: 0, end: 13, by: "model" },
      { start: 13, end: 26, by: "person" },
      { start: 26, end: 27, by: "model" },
    ];
    expect(requests()).toEqual([
      {
        method: "PATCH",
        path: `/drafts/${draft.id}`,
        body: { input: shown(edited), provenance: [{ field: "rationale", spans }] },
      },
      {
        method: "POST",
        path: `/drafts/${draft.id}/send`,
        body: { input: shown(edited), base_version: 3 },
      },
    ]);
    expect(result.current.viaDraft).toBe(true);
    expect(result.current.isSuccess).toBe(true);
  });

  it("sends a Draft left as drafted without changing it first", async () => {
    answers(sentAnswer());
    const { result } = decide();
    await press(result, "Within budget.");
    expect(requests().map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /drafts/${draft.id}/send`,
    ]);
    expect(result.current.isSuccess).toBe(true);
  });

  it("answers a lost connection with its error, reading nothing again, and is sent on the next press", async () => {
    answers(new TypeError("Failed to fetch"), sentAnswer());
    const { result } = decide();
    await press(result, "Within budget.");
    expect(result.current.error).toMatchObject({ code: "network" });
    expect(fetch).toHaveBeenCalledOnce();
    await press(result, "Within budget.");
    expect(requests().map((r) => r.path)).toEqual([
      `/drafts/${draft.id}/send`,
      `/drafts/${draft.id}/send`,
    ]);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("confirms the assignment the send closed in the store, at the answer's sync id", async () => {
    // My work as read at feed position 10, its row of this case open in the store.
    const inboxRow = assignmentRow(1, { case_id: caseId });
    const waiting = workList(workParams({}));
    queryClient
      .getQueryCache()
      .build(queryClient, waiting as never)
      .setData({
        pages: [{ items: [inboxRow], next_cursor: null, total: 1 }],
        pageParams: [undefined],
      });
    hold(queryClient, waiting.queryKey, "assignment", [{ id: inboxRow.id, data: inboxRow }], "10");
    answers(
      json(
        200,
        { draft: { ...draft, status: "sent" }, result: commandResult(caseDetail()) },
        {},
        "12",
      ),
    );
    const { result } = decide();
    await press(result, "Within budget.");
    expect(result.current.isSuccess).toBe(true);
    expect(replicaOf(queryClient).store.get("assignment", inboxRow.id)).toMatchObject({
      at: "12",
      data: null,
    });
  });

  /**
   * The server as it answers a Draft: `update-draft` refuses a closed one, and `send-draft` sends
   * an open one, or answers a sent one whose input matches again as it was sent, with no feed
   * position (sync id 0) and the replay header (drafts/send.ts, `ready`'s replay). The first send
   * is applied and its answer lost.
   */
  function draftServer() {
    let sentWith: string | undefined;
    const update = (input: unknown) =>
      sentWith === undefined
        ? json(200, { ...draft, amended_input: input })
        : json(409, failure("conflict", "This draft was already sent or discarded."));
    const send = (input: unknown) => {
      if (sentWith === undefined) {
        sentWith = JSON.stringify(input);
        throw new TypeError("Failed to fetch");
      }
      if (sentWith !== JSON.stringify(input))
        return json(409, failure("conflict", "This draft was already sent."));
      const answer = {
        draft: { ...draft, status: "sent" },
        result: commandResult(caseDetail({ version: 4 })),
      };
      return json(200, answer, { "idempotent-replayed": "true" }, "0");
    };
    fetch = vi.fn(async (url: string, init: RequestInit) => {
      const { input } = JSON.parse(String(init.body)) as { input: unknown };
      if (init.method === "PATCH") return update(input);
      if (url.endsWith("/send")) return send(input);
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal("fetch", fetch);
  }

  it("ends as sent when pressed again after a send whose answer was lost, an edited reason included", async () => {
    draftServer();
    queryClient.setQueryData(keys.lists("assignments"), { items: [] });
    const { result } = decide();
    const edited = "Within budget, and checked.";
    await press(result, edited);
    expect(result.current.error).toMatchObject({ code: "network" });
    await press(result, edited);
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.error).toBeNull();
    // The Draft kept the reader's words once; the send was asked again.
    expect(requests().map((r) => `${r.method} ${r.path}`)).toEqual([
      `PATCH /drafts/${draft.id}`,
      `POST /drafts/${draft.id}/send`,
      `POST /drafts/${draft.id}/send`,
    ]);
    // A replay names no feed position, so the lists only the server can judge are read again.
    expect(queryClient.getQueryState(keys.lists("assignments"))?.isInvalidated).toBe(true);
  });

  it("ends as sent when pressed again unedited after a send whose answer was lost", async () => {
    draftServer();
    const { result } = decide();
    await press(result, "Within budget.");
    await press(result, "Within budget.");
    expect(result.current.isSuccess).toBe(true);
    expect(requests().map((r) => r.path)).toEqual([
      `/drafts/${draft.id}/send`,
      `/drafts/${draft.id}/send`,
    ]);
  });

  it("says the server's sentence, not that another decision won, when a changed reason meets the Draft its own send closed", async () => {
    draftServer();
    const lost: LostRace[] = [];
    const { result } = decide((race) => lost.push(race));
    await press(result, "Within budget, and checked.");
    await press(result, "Within budget, checked twice.");
    expect(result.current.error).toMatchObject({
      code: "conflict",
      message: "This draft was already sent or discarded.",
    });
    expect(lost).toEqual([]);
  });

  it("tells a lost race when keeping the reader's words meets any other conflict", async () => {
    answers(json(409, failure("conflict", "The case changed since this was drafted.")));
    const lost: LostRace[] = [];
    const { result } = decide((race) => lost.push(race));
    await press(result, "Within budget, and checked.");
    expect(result.current.error).toMatchObject({ code: "conflict" });
    expect(lost).toHaveLength(1);
  });

  it("asks again for the reader's words under the same key and request when that answer was lost, the Draft read again meanwhile", async () => {
    answers(new TypeError("Failed to fetch"), json(200, draft), sentAnswer());
    const hook = decide();
    const edited = "Within budget, and checked.";
    await press(hook.result, edited);
    // The Draft read again with other spans; the request kept for the reader's words is the first.
    hook.rerender({
      ...draft,
      provenance: [{ field: "rationale", spans: [{ start: 0, end: 14, by: "person" }] }],
    });
    await press(hook.result, edited);
    const calls = fetch.mock.calls as [string, RequestInit][];
    const keyOf = (n: number) =>
      (calls[n]?.[1].headers as Record<string, string> | undefined)?.["idempotency-key"];
    expect(requests().map((r) => r.method)).toEqual(["PATCH", "PATCH", "POST"]);
    expect(keyOf(0)).toBeDefined();
    expect(keyOf(1)).toBe(keyOf(0));
    expect(requests()[1]?.body).toEqual(requests()[0]?.body);
    expect(hook.result.current.isSuccess).toBe(true);
  });
});
