import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failure, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { comment } from "../testing/stories";
import { keys } from "./keys";
import { hold, replicaOf } from "./replica";
import { type Comment, commentList } from "./tables";
import { useWrite } from "./writes";

const read = {
  project_id: "0190a000-0000-7000-8000-0000000000aa",
  case_id: "0190a000-0000-7000-8000-000000000001",
  read_through: "2026-09-27T10:00:00.000Z",
};
const cases = keys.lists("cases", { project_id: read.project_id });

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
/** Answers each write in turn. */
const answers = (...queue: (Response | Error)[]) => {
  fetch = vi.fn(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("No answer left for this request.");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetch);
};
const keyOf = (call: number) =>
  ((fetch.mock.calls[call] as [string, RequestInit])[1].headers as Record<string, string>)[
    "idempotency-key"
  ];

const write = (items?: (rows: string[]) => string[]) =>
  renderHook(
    () =>
      useWrite<"mark-case-read", string>("mark-case-read", {
        invalidates: [cases],
        ...(items ? { patch: { queryKey: cases, items } } : {}),
      }),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  ).result;

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  queryClient.clear();
});

describe("useWrite", () => {
  it("mints a key for each write, so a second press is a second write", async () => {
    answers(json(200, { read_through: read.read_through }), json(200, { read_through: "x" }));
    const result = write();
    await act(() => result.current.mutateAsync(read));
    await act(() => result.current.mutateAsync(read));
    expect(keyOf(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it("sends its one retry after a lost connection with the key it minted", async () => {
    answers(new TypeError("Failed to fetch"), json(200, { read_through: read.read_through }));
    const result = write();
    await act(() => result.current.mutateAsync(read));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("patches as it is sent, and is pending until what it invalidates is read again", async () => {
    answers(json(200, { read_through: read.read_through }));
    let answerRead = () => {};
    const reads = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          answerRead = () => resolve("read again");
        }),
    );
    queryClient.setQueryData(cases, { items: ["as it was"], next_cursor: null });
    // Shown, and fresh until the write makes it stale.
    const active = new QueryObserver(queryClient, {
      queryKey: cases,
      queryFn: reads,
      staleTime: Number.POSITIVE_INFINITY,
    });
    const stop = active.subscribe(() => {});
    const patched = vi.fn(() => ["patched"]);
    const result = write(patched);
    let writing: Promise<unknown> = Promise.resolve();
    act(() => {
      writing = result.current.mutateAsync(read);
    });
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(cases)).toEqual({ items: ["patched"], next_cursor: null }),
    );
    await vi.waitFor(() => expect(reads).toHaveBeenCalled());
    expect(queryClient.isMutating()).toBe(1);
    await act(async () => {
      answerRead();
      await writing;
    });
    expect(queryClient.isMutating()).toBe(0);
    expect(queryClient.getQueryData(cases)).toBe("read again");
    stop();
  });
});

describe("useWrite in the store", () => {
  const posted = comment(2);
  const scope = `case:${posted.case_id}`;
  const listKey = commentList({ case_id: posted.case_id as string }).queryKey;
  const writeComment = () =>
    renderHook(
      () =>
        useWrite<"create-comment", Comment>("create-comment", {
          invalidates: [listKey],
          store: { model: "comment", edit: (store) => store.insert({ ...posted, pending: true }) },
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
  const shown = () => replicaOf(queryClient).store.collections.comment.get(posted.id)?.data;
  const input = { id: posted.id, case_id: posted.case_id as string, body: "x" };

  it("shows a comment at once, and rolls it back when the server refuses it", async () => {
    let refuse = () => {};
    answers();
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve(json(403, failure("not_permitted", "You may not comment here.")));
        }),
    );
    const result = writeComment();
    let writing: Promise<unknown> = Promise.resolve();
    act(() => {
      writing = result.current.mutateAsync(input).catch(() => null);
    });
    await vi.waitFor(() => expect(shown()).toMatchObject({ pending: true }));
    refuse();
    await act(async () => {
      await writing;
    });
    await vi.waitFor(() => expect(shown()).toBeUndefined());
  });

  it("keeps the server's own comment once the store has it, without reading the list again", async () => {
    hold(queryClient, listKey, "comment", [], "10", { scope });
    answers(
      json(201, posted, {}, "11"),
      json(
        200,
        {
          events: [],
          rows: [{ model: "comment", id: posted.id, data: posted }],
          tombstones: [],
          sync_id: "11",
          has_more: false,
        },
        {},
        "11",
      ),
    );
    const active = new QueryObserver(queryClient, {
      queryKey: listKey,
      queryFn: vi.fn(async () => ({ items: [], next_cursor: null, read_through: null })),
      staleTime: Number.POSITIVE_INFINITY,
    });
    queryClient.setQueryData(listKey, { items: [], next_cursor: null, read_through: null });
    const stop = active.subscribe(() => {});
    const result = writeComment();
    await act(() => result.current.mutateAsync(input));
    await vi.waitFor(() => expect(shown()).toEqual(posted));
    expect(fetch).toHaveBeenCalledTimes(2);
    stop();
  });
});
