import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseDetail, commandResult, failure, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { IN_FLIGHT_RETRY_MS, useCommand } from "./command";
import { keys } from "./keys";

const projectId = "0190a000-0000-7000-8000-0000000000aa";
const caseId = "0190a000-0000-7000-8000-000000000001";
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

function command() {
  return renderHook(
    () => useCommand("decide", { projectId, caseId }),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  ).result;
}
type Hook = ReturnType<typeof command>;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Sends without waiting for the answer. */
function start(result: Hook, body = approve, expectedVersion?: number) {
  let sending: Promise<unknown> = Promise.resolve();
  act(() => {
    sending = result.current.send(body, expectedVersion === undefined ? {} : { expectedVersion });
  });
  return sending;
}
/** Waits for the answer, and for React Query to tell the hook, which it does on the next task. */
const settle = (sending: Promise<unknown>) =>
  act(async () => {
    await sending;
    await tick();
  });
const send = (result: Hook, body = approve, expectedVersion?: number) =>
  settle(start(result, body, expectedVersion));
const invalidated = (key: readonly unknown[]) =>
  queryClient.getQueryState(key)?.isInvalidated ?? false;

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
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

  it("keeps the key when only the version sent changes, and sends the new version", async () => {
    answers(new TypeError("Failed to fetch"), new TypeError("Failed to fetch"));
    const result = command();
    await send(result, approve, 3);
    await send(result, approve, 4);
    expect(JSON.parse(sentAt(0).body as string)).toEqual({ ...approve, expected_version: 3 });
    expect(JSON.parse(sentAt(1).body as string)).toEqual({ ...approve, expected_version: 4 });
    expect(keyOf(1)).toBe(keyOf(0));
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
    await send(result, approve, 3);
    expect(result.current.error).toMatchObject({ code: "conflict", changes });
    expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(current);
    await send(result, approve, 7);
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
      await vi.advanceTimersByTimeAsync(IN_FLIGHT_RETRY_MS);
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
        await vi.advanceTimersByTimeAsync(IN_FLIGHT_RETRY_MS);
        await sending;
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(result.current.error).toEqual(expected && expect.objectContaining({ code: expected }));
    }
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(new Set([0, 1, 2, 3].map(keyOf)).size).toBe(1);
  });

  it("writes the case on success, drops its previews, and stays pending until its lists are read", async () => {
    const detail = caseDetail({ version: 4 });
    answers(json(200, commandResult(detail)));
    let listRead: () => void = () => {};
    const history = new QueryObserver(queryClient, {
      queryKey: keys.list("history", { project_id: projectId, case_id: caseId }, "pages"),
      queryFn: () => new Promise((resolve) => (listRead = () => resolve({ items: [] }))),
    });
    const stopHistory = history.subscribe(() => {});
    listRead();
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
    let answered = false;
    const sending = start(result).then(() => {
      answered = true;
    });
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(keys.caseDetail(caseId))).toEqual(detail),
    );
    await tick();
    expect(queryClient.getQueryData(previewKey)).toBeUndefined();
    expect(answered).toBe(false);
    listRead();
    await settle(sending);
    expect(answered).toBe(true);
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

describe("useCommand for start-case", () => {
  const intake = {
    process_id: "0190a000-0000-7000-8000-0000000000bb",
    intake_values: { vendor: "Northwind" },
  };
  function starting() {
    return renderHook(
      () => useCommand("start-case", { projectId }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
  }
  const url = (call: number) => (fetch.mock.calls[call] as unknown as [string])[0];

  it("posts to the project's cases, with no case, and keeps its key across a network failure", async () => {
    answers(new TypeError("Failed to fetch"), json(201, commandResult(caseDetail())));
    const result = starting();
    await act(async () => {
      await result.current.send(intake);
      await tick();
    });
    expect(result.current.error).toMatchObject({ code: "network" });
    await act(async () => {
      await result.current.send(intake);
      await tick();
    });
    expect(url(0)).toBe(`/api/v1/projects/${projectId}/cases`);
    expect(JSON.parse(sentAt(0).body as string)).toEqual(intake);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("writes the case it answers and marks the project's lists stale", async () => {
    const started = caseDetail({ version: 1, title: "Northwind" });
    queryClient.setQueryData(keys.lists("cases", { project_id: projectId }), { items: [] });
    queryClient.setQueryData(keys.lists("assignments"), { items: [] });
    answers(json(201, commandResult(started)));
    const result = starting();
    let answer: unknown;
    await act(async () => {
      answer = await result.current.send(intake);
      await tick();
    });
    expect(answer).toMatchObject({ case: { id: started.case.id } });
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
    await act(async () => {
      await result.current.send(intake);
      await tick();
    });
    expect(result.current.error).toMatchObject({ code: "invalid", issues });
  });
});
