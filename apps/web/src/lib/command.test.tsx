import { toast } from "@ofrecord/ui/components/toast";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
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
import { assignmentRow } from "../testing/stories";
import { IN_FLIGHT_RETRY_MS, useCommand } from "./command";
import { keys } from "./keys";
import { hold, replicaOf } from "./replica";
import { ECHO_MS } from "./sync";
import { workList } from "./tables";
import { workParams } from "./work";

const waitingList = workList(workParams({}));

const approve = { requirement_id: "budget", outcome: "Approve" };

let fetch: ReturnType<typeof vi.fn>;
let queryClient: QueryClient;

/** Answers the next requests in turn; a function answers when it is called. */
function answers(...queue: (Response | Error | (() => Promise<Response>))[]) {
  fetch = vi.fn(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("No answer left for this request.");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  });
  vi.stubGlobal("fetch", fetch);
}
const sentAt = (call: number) => (fetch.mock.calls[call] as unknown as [string, RequestInit])[1];
const keyOf = (call: number) => (sentAt(call).headers as Record<string, string>)["idempotency-key"];

/** The command's hook, shown against the case's `version`, which a later render may move. */
function mount<N extends Parameters<typeof useCommand>[0] = "decide">(
  name = "decide" as N,
  ids: { projectId: string; caseId?: string } = { projectId, caseId },
  version = 3,
) {
  return renderHook(
    (shown: number) => useCommand(name, { ...ids, version: shown } as never),
    version,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
}
const command = <N extends Parameters<typeof useCommand>[0] = "decide">(
  name = "decide" as N,
  ids: { projectId: string; caseId?: string } = { projectId, caseId },
) => mount(name, ids).result;
type Hook<B> = { current: { send: (body: B) => Promise<unknown> } };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Sends without waiting for the answer, which the promise it returns gives. */
function start<B = typeof approve>(result: Hook<B>, body = approve as B) {
  let sending: Promise<unknown> = Promise.resolve();
  act(() => {
    sending = result.current.send(body);
  });
  return sending;
}
/** Waits for the answer, and for React Query to tell the hook, which it does on the next task. */
const settle = (sending: Promise<unknown>) =>
  act(async () => {
    await sending;
    await tick();
  });
const send = <B = typeof approve>(result: Hook<B>, body = approve as B) =>
  settle(start(result, body));
const invalidated = (key: readonly unknown[]) =>
  queryClient.getQueryState(key)?.isInvalidated ?? false;

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  vi.useRealTimers();
  queryClient.clear();
});

describe("useCommand", () => {
  it("mints the key on the first send and sends the same key after a network failure", async () => {
    answers(new TypeError("Failed to fetch"), json(200, commandResult(caseDetail())));
    const result = command();
    await send(result);
    expect(result.current.error).toMatchObject({ code: "network" });
    await send(result);
    expect(keyOf(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("keeps the key after a server error, and mints a new one for a changed body", async () => {
    answers(
      json(500, failure("internal", "The request could not be completed.")),
      json(500, failure("internal", "The request could not be completed.")),
      new TypeError("Failed to fetch"),
    );
    const result = command();
    await send(result);
    await send(result);
    await send(result, { ...approve, outcome: "Return" });
    expect(keyOf(1)).toBe(keyOf(0));
    expect(keyOf(2)).not.toBe(keyOf(0));
  });

  it("keeps the key after a limit's 429, which the server stores under no key", async () => {
    answers(
      json(429, failure("too_many_requests", "Try again in a minute."), { "retry-after": "60" }),
      json(200, commandResult(caseDetail())),
    );
    const result = command();
    await send(result);
    expect(result.current.error).toMatchObject({ code: "too_many_requests" });
    await send(result);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("keeps the key when only the version sent changes, and sends the new version", async () => {
    answers(new TypeError("Failed to fetch"), new TypeError("Failed to fetch"));
    const { result, rerender } = mount();
    await send(result);
    rerender(4);
    await send(result);
    expect(JSON.parse(sentAt(0).body as string)).toEqual({ ...approve, expected_version: 3 });
    expect(JSON.parse(sentAt(1).body as string)).toEqual({ ...approve, expected_version: 4 });
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("sends a versioned command against the case's version without the caller naming it", async () => {
    answers(json(200, commandResult(caseDetail())));
    const { result } = renderHook(
      () => useCommand("waive-requirement", { projectId, caseId, version: 7 }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    const body = { requirement_id: "budget", reason: "Not needed under 10,000." };
    await settle(start(result, body));
    expect(JSON.parse(sentAt(0).body as string)).toEqual({ ...body, expected_version: 7 });
  });

  it("is not given a versioned command without the version its caller shows, and sends none for the rest", async () => {
    // @ts-expect-error A versioned command is never sent without the case's version.
    const unversioned: Parameters<typeof useCommand<"decide">>[1] = { projectId, caseId };
    expect(unversioned).not.toHaveProperty("version");
    answers(json(201, commandResult(caseDetail())));
    const intake = { process_id: caseId, intake_values: {} };
    await send(mount("start-case", { projectId }, 7).result, intake);
    expect(JSON.parse(sentAt(0).body as string)).toEqual(intake);
  });

  it("clears the key on success", async () => {
    answers(json(200, commandResult(caseDetail())), json(200, commandResult(caseDetail())));
    const result = command();
    await send(result);
    await send(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it("clears the key on a conflict, writes the case as it now stands, and keeps what changed", async () => {
    const current = caseDetail({ version: 7, title: "Northwind, as it now stands" });
    const changes = ["Rowan Reviewer chose Approve on Legal review."];
    answers(
      json(
        409,
        failure("conflict", "The case changed since you last saw it.", { current, changes }),
      ),
      new TypeError("Failed to fetch"),
    );
    const result = command();
    await send(result);
    expect(result.current.error).toMatchObject({ code: "conflict", changes });
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(current);
    await send(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it("reads the case again after a refusal, and judges the next press afresh with a new key", async () => {
    queryClient.setQueryData(keys.caseDetail(caseId), caseDetail());
    answers(
      json(
        422,
        failure("refused", "Approval is not open.", {
          refusal: { code: "not-open", message: "Approval is not open." },
        }),
      ),
      new TypeError("Failed to fetch"),
    );
    const result = command();
    await send(result);
    expect(invalidated(keys.caseDetail(caseId))).toBe(true);
    await send(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it.each([
    [400, "invalid", "Approve needs a reason."],
    [403, "not_permitted", "You do not have permission to do that."],
  ])("ends the key after a %i, which the server stored", async (status, code, message) => {
    answers(json(status, failure(code, message)), new TypeError("Failed to fetch"));
    const result = command();
    await send(result);
    expect(result.current.error).toMatchObject({ code });
    await send(result);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it("marks nothing stale after a network failure", async () => {
    queryClient.setQueryData(keys.caseDetail(caseId), caseDetail());
    answers(new TypeError("Failed to fetch"));
    await send(command());
    expect(invalidated(keys.caseDetail(caseId))).toBe(false);
  });

  it("asks once more with the same key when the first request is still in flight", async () => {
    vi.useFakeTimers();
    answers(
      json(409, failure("in_flight", "This request is still being processed.")),
      json(200, commandResult(caseDetail())),
    );
    const result = command();
    const sending = start(result);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(IN_FLIGHT_RETRY_MS + 1);
      await sending;
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).toBe(keyOf(0));
    expect(result.current.error).toBeNull();
  });

  it("keeps the key through a request in flight twice and through an answer it cannot read", async () => {
    vi.useFakeTimers();
    const inFlight = () =>
      json(409, failure("in_flight", "This request is still being processed."));
    answers(
      inFlight(),
      inFlight(),
      new Response("<html>", { status: 200 }),
      json(200, commandResult(caseDetail())),
    );
    const result = command();
    for (const expected of ["in_flight", "unreadable", null]) {
      const sending = start(result);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(IN_FLIGHT_RETRY_MS + 1);
        await sending;
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(result.current.error).toEqual(expected && expect.objectContaining({ code: expected }));
    }
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(new Set([0, 1, 2, 3].map(keyOf)).size).toBe(1);
  });

  it("writes the case on success, drops its previews, and ends pending without waiting for its lists", async () => {
    const detail = caseDetail({ version: 4 });
    answers(json(200, commandResult(detail)));
    const historyKey = keys.list("history", { project_id: projectId, case_id: caseId }, "pages");
    let historyReads = 0;
    const history = new QueryObserver(queryClient, {
      queryKey: historyKey,
      queryFn: () => {
        historyReads++;
        // The first read answers; the one after the command never does.
        return historyReads === 1 ? Promise.resolve({ items: [] }) : new Promise(() => {});
      },
    });
    const stopHistory = history.subscribe(() => {});
    await vi.waitFor(() => expect(history.getCurrentResult().isSuccess).toBe(true));
    const previewKey = keys.casePreview(caseId, "decide", { outcome: "Approve" });
    const previewRead = vi.fn(() => new Promise(() => {}));
    queryClient.setQueryData(previewKey, { confirmation: "Approve ends Case 4 as approved." });
    const stopPreview = new QueryObserver(queryClient, {
      queryKey: previewKey,
      queryFn: previewRead,
      staleTime: Infinity,
    }).subscribe(() => {});

    const result = command();
    await send(result);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(detail);
    expect(queryClient.getQueryData(previewKey)).toBeUndefined();
    expect(result.current.isPending).toBe(false);
    // Its lists are read again, and pending ended while that read is still out.
    expect(historyReads).toBe(2);
    expect(previewRead).not.toHaveBeenCalled();
    stopHistory();
    stopPreview();
  });

  it("writes nothing to the cache before the server answers", async () => {
    const before = caseDetail({ version: 3 });
    queryClient.setQueryData(keys.caseDetail(caseId), before);
    let respond: (response: Response) => void = () => {};
    answers(() => new Promise((resolve) => (respond = resolve)));
    const result = command();
    const sending = start(result);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(result.current.isPending).toBe(true);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toBe(before);
    respond(json(200, commandResult(caseDetail({ version: 4 }))));
    await settle(sending);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(caseDetail({ version: 4 }));
  });
});

describe("a refused command whose control has gone", () => {
  it("says the server's sentence in a toast, and only once the control has gone", async () => {
    const added = vi.spyOn(toast, "add");
    let refuse = () => {};
    answers(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve(json(409, failure("refused", "Someone else decided this step.")));
        }),
      json(409, failure("refused", "Shown at the control.")),
    );
    const rendered = mount();
    const sending = start(rendered.result);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    rendered.unmount();
    refuse();
    await sending;
    await vi.waitFor(() =>
      expect(added).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Someone else decided this step." }),
      ),
    );
    added.mockClear();
    await start(command());
    expect(added).not.toHaveBeenCalled();
  });
});

describe("useCommand settles on its echo", () => {
  const inboxRow = assignmentRow(1, { case_id: caseId });
  /** My work as read at feed position 10, so the store holds its row and its cursor is 10. */
  function holdMyWork() {
    queryClient
      .getQueryCache()
      .build(queryClient, waitingList as never)
      .setData({
        pages: [{ items: [inboxRow], next_cursor: null, total: 1 }],
        pageParams: [undefined],
      });
    hold(
      queryClient,
      waitingList.queryKey,
      "assignment",
      [{ id: inboxRow.id, data: inboxRow }],
      "10",
    );
  }
  const decided = {
    events: [],
    rows: [{ model: "assignment", id: inboxRow.id, data: { ...inboxRow, status: "completed" } }],
    tombstones: [],
    sync_id: "12",
    has_more: false,
  };

  it("settles at once on its confirmed answer, and the delta says what the row became", async () => {
    holdMyWork();
    let echo: () => void = () => {};
    answers(
      json(200, commandResult(caseDetail({ version: 4 })), {}, "12"),
      () => new Promise((resolve) => (echo = () => resolve(json(200, decided, {}, "12")))),
    );
    const result = command();
    await send(result);
    // Answered before the delta: the case and the decided row, which the answer no longer holds
    // open, are in the store at the answer's position.
    expect(result.current.isPending).toBe(false);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(caseDetail({ version: 4 }));
    expect(replicaOf(queryClient).store.get("assignment", inboxRow.id)).toMatchObject({
      at: "12",
      data: null,
    });
    // The delta after the store's cursor, asked for at once.
    expect((fetch.mock.calls[1] as unknown as [string])[0]).toBe(
      "/api/v1/sync/delta?after=10&limit=500",
    );
    await act(async () => {
      echo();
      await tick();
    });
    expect(replicaOf(queryClient).store.get("assignment", inboxRow.id)?.data?.status).toBe(
      "completed",
    );
    // The store moved the row; My work is not read again.
    expect(invalidated(waitingList.queryKey)).toBe(false);
  });

  it("reads the lists only the server can judge again when its change does not arrive in time", async () => {
    vi.useFakeTimers();
    holdMyWork();
    answers(
      json(200, commandResult(caseDetail({ version: 4 })), {}, "12"),
      () => new Promise(() => {}),
    );
    const result = command();
    const sending = start(result);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await sending;
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.isPending).toBe(false);
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(caseDetail({ version: 4 }));
    expect(invalidated(waitingList.queryKey)).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ECHO_MS);
    });
    expect(invalidated(waitingList.queryKey)).toBe(true);
  });
});

describe("useCommand for start-case", () => {
  const intake = {
    process_id: "0190a000-0000-7000-8000-0000000000bb",
    intake_values: { vendor: "Northwind" },
  };
  const starting = () => command("start-case", { projectId });

  it("posts to the project's cases, with no case", async () => {
    answers(json(201, commandResult(caseDetail())));
    await send(starting(), intake);
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe(
      `/api/v1/projects/${projectId}/cases`,
    );
    expect(JSON.parse(sentAt(0).body as string)).toEqual(intake);
  });

  it("writes the case it answers and marks the project's lists stale", async () => {
    const started = caseDetail({ version: 1, title: "Northwind" });
    queryClient.setQueryData(keys.lists("cases", { project_id: projectId }), { items: [] });
    queryClient.setQueryData(keys.lists("assignments"), { items: [] });
    answers(json(201, commandResult(started)));
    const sending = start(starting(), intake);
    await settle(sending);
    expect(await sending).toMatchObject({ case: { id: started.case.id } });
    expect(queryClient.getQueryData(keys.caseDetail(started.case.id))).toEqual(started);
    expect(invalidated(keys.lists("cases", { project_id: projectId }))).toBe(true);
    expect(invalidated(keys.lists("assignments"))).toBe(true);
  });

  it("gives each field's problem as the server names it", async () => {
    const issues = [
      { path: ["intake_values", "amount"], message: "Amount is required." },
      { path: ["intake_values", "reason"], message: "Reason for the purchase is required." },
    ];
    answers(json(400, failure("invalid", "2 fields need changes.", { issues })));
    const result = starting();
    await send(result, intake);
    expect(result.current.error).toMatchObject({ code: "invalid", issues });
  });
});
