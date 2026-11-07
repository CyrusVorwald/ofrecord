import type { ViewRow } from "@ofrecord/schemas";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { json } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { listDefaults, type View } from "./case-list";
import {
  displays,
  shownDisplay,
  useListDisplay,
  useOwnReading,
  useRememberedFilter,
} from "./display";
import { forgetBrowser } from "./remembered";

const saved: View = {
  id: "0190a000-0000-7000-8000-00000000e001",
  name: "Mine",
  search: {},
  row: {
    definition: { ...listDefaults, group: "process", sort: "created" },
  } as unknown as ViewRow,
};
const preference = (display: Record<string, unknown>) => ({
  view_key: `view:${saved.id}`,
  display,
  filter: null,
  insight: null,
  updated_at: "2026-10-15T00:00:00.000Z",
});

describe("a reader's display over a View's", () => {
  it("is the View's for everyone until the reader changes theirs, and says when theirs differs", () => {
    expect(displays(saved, undefined)).toMatchObject({ differs: false, own: { group: "process" } });
    const own = displays(saved, preference({ group: "stage" }));
    expect(own).toMatchObject({
      differs: true,
      base: { group: "process" },
      own: { group: "stage", sort: "created" },
    });
  });

  it("is read with an address's display over the reader's, as a shared link shows", () => {
    const items = [preference({ group: "stage" })];
    expect(shownDisplay({ group: "timeliness" }, saved, { items }).group).toBe("timeliness");
    expect(shownDisplay({}, saved, { items }).group).toBe("stage");
    expect(shownDisplay({}, { id: "active", name: "Active", search: {} }, undefined)).toEqual(
      listDefaults,
    );
  });
});

const PROJECT = "0190a000-0000-7000-8000-0000000000aa";

/**
 * A server of one reader's preference row that answers the newest write waiting first, and stores
 * each write as it answers it, not as it arrives, as a slow first request lands after a second.
 */
function slowServer() {
  let stored: Record<string, unknown> | undefined;
  const waiting: { body: Record<string, unknown>; answer: () => void }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET")
        return json(200, { items: stored ? [stored] : [] }, {}, "0");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Promise<Response>((resolve) =>
        waiting.push({
          body,
          answer: () => {
            stored = {
              view_key: body.view_key,
              display: body.display ?? stored?.display ?? {},
              filter: null,
              insight: body.insight === undefined ? (stored?.insight ?? null) : body.insight,
              updated_at: "2026-11-06T00:00:00.000Z",
            };
            resolve(json(200, stored, {}, "0"));
          },
        }),
      );
    }),
  );
  return {
    waiting,
    stored: () => stored,
    /** Answers every write that reaches it, the newest waiting first, until none is left. */
    async answerAll() {
      for (;;) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
        const next = waiting.pop();
        if (!next) return;
        await act(async () => next.answer());
      }
    },
  };
}

const withClient = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (children: React.ReactNode) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
};
const moment = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

describe("a reader's changes to one list", () => {
  it("two quick display changes are stored in the order the reader made them", async () => {
    const server = slowServer();
    const { result } = renderHook(() => useListDisplay(PROJECT, saved), undefined, withClient());
    await moment();
    act(() => result.current.change({ group: "stage" }));
    act(() => result.current.change({ group: "timeliness" }));
    await server.answerAll();
    expect(server.stored()?.display).toEqual({ group: "timeliness" });
  });

  it("shows the second of two quick changes while it waits, though the first's answer is read again", async () => {
    const server = slowServer();
    const { result } = renderHook(() => useListDisplay(PROJECT, saved), undefined, withClient());
    await moment();
    act(() => result.current.change({ group: "stage" }));
    act(() => result.current.change({ group: "timeliness" }));
    await moment();
    // The first is answered; the server now holds it, and its row is read again.
    await act(async () => server.waiting.shift()?.answer());
    await moment();
    await moment();
    expect(server.waiting.map((w) => w.body.display)).toEqual([{ group: "timeliness" }]);
    expect(result.current.display.group).toBe("timeliness");
    await server.answerAll();
    expect(result.current.display.group).toBe("timeliness");
  });

  it("a reading change and a display change on the same list go one after the other", async () => {
    const server = slowServer();
    const { result } = renderHook(
      () => ({
        display: useListDisplay(PROJECT, saved),
        reading: useOwnReading(PROJECT, saved, { measure: "cases" }),
      }),
      undefined,
      withClient(),
    );
    await moment();
    act(() => result.current.display.change({ group: "stage" }));
    act(() => result.current.reading.change({ measure: "decisions" }));
    await moment();
    expect(server.waiting.map((w) => Object.keys(w.body))).toEqual([["view_key", "display"]]);
    await server.answerAll();
    expect(server.stored()).toMatchObject({
      display: { group: "stage" },
      insight: { measure: "decisions" },
    });
  });
});

describe("a filter remembered offline", () => {
  const filter = { and: [{ field: "stage", op: "is", value: "Review" }] } as never;

  it("is kept in this tab alone, sent nowhere, and given up for a later one sent online", async () => {
    const server = slowServer();
    const wrap = withClient();
    const shown = () =>
      renderHook(() => useRememberedFilter(PROJECT, saved), undefined, wrap).result;
    const first = shown();
    await moment();
    act(() => onlineManager.setOnline(false));
    try {
      act(() => first.current.remember(filter));
      await moment();
      expect(first.current.remembered).toEqual(filter);
      expect(server.waiting).toEqual([]);
      // Another part of the page reading the same list sees it too.
      const other = shown();
      expect(other.current.remembered).toEqual(filter);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    act(() => first.current.remember(null));
    await moment();
    expect(server.waiting.map((w) => w.body.filter)).toEqual([null]);
    expect(first.current.remembered).toBeNull();
    await server.answerAll();
    expect(first.current.remembered).toBeNull();
  });

  /** The list's remembered filter and its display, as one page shows both, kept offline. */
  async function keptOffline() {
    slowServer();
    const wrap = withClient();
    const result = renderHook(
      () => ({
        filter: useRememberedFilter(PROJECT, saved),
        display: useListDisplay(PROJECT, saved),
      }),
      undefined,
      wrap,
    ).result;
    await moment();
    act(() => onlineManager.setOnline(false));
    try {
      act(() => result.current.filter.remember(filter));
      await moment();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    expect(result.current.filter.remembered).toEqual(filter);
    return result;
  }

  it("stays while a change that carries no filter is sent, a change of the display or a reset", async () => {
    const result = await keptOffline();
    act(() => result.current.display.change({ group: "stage" } as never));
    await moment();
    expect(result.current.filter.remembered).toEqual(filter);
    act(() => result.current.display.reset());
    await moment();
    expect(result.current.filter.remembered).toEqual(filter);
  });

  it("is forgotten as the reader signs out, with all this browser keeps for them", async () => {
    const result = await keptOffline();
    act(() => forgetBrowser());
    expect(result.current.filter.remembered).toBeNull();
  });
});
