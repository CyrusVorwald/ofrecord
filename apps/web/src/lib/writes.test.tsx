import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { keys } from "./keys";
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
