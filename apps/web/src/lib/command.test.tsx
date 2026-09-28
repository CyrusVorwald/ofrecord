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

  it("reads the case again after a refusal, so the next press is judged on it", async () => {
    queryClient.setQueryData(keys.caseDetail(caseId), caseDetail());
    answers(
      json(
        422,
        failure("refused", "Approval is not open.", {
          refusal: { code: "not-open", message: "Approval is not open." },
        }),
      ),
    );
    const result = command();
    await send(result);
    expect(invalidated(keys.caseDetail(caseId))).toBe(true);
  });

  it("reads the case again after a lost answer, shows its message, and sends nothing more", async () => {
    queryClient.setQueryData(keys.caseDetail(caseId), caseDetail());
    answers(
      json(409, failure("answer_lost", "It was recorded, but its answer was lost.")),
      new TypeError("Failed to fetch"),
    );
    const result = command();
    await send(result);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.current.error).toMatchObject({
      code: "answer_lost",
      message: "It was recorded, but its answer was lost.",
    });
    expect(invalidated(keys.caseDetail(caseId))).toBe(true);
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
