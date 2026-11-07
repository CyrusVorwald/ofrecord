import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failure, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import type { InboxRow } from "./inbox";
import { useInboxBadge, useInboxWrites } from "./inbox-writes";
import { keys } from "./keys";

// The badge's count as each Inbox write moves it: at once as it is sent, then read again once the
// server answers, accepted or refused, so the server's own count stands.

const key = (n: number) => `case:0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, over: Partial<InboxRow> = {}): InboxRow => ({
  id: key(n),
  case: null,
  main: {
    id: `n${n}`,
    kind: "assigned",
    created_at: `2026-10-1${n}T10:00:00.000Z`,
    unread: true,
    actor: null,
    reason: "Budget review is waiting on you.",
    excerpt: null,
    comment_id: null,
    requirement: null,
    assignment_id: null,
    outcome: null,
    export: null,
  },
  others: [],
  unread: true,
  done: false,
  snoozed_until: null,
  moved_to_inbox_at: `2026-10-1${n}T10:00:00.000Z`,
  marked_unread_at: null,
  ...over,
});
const unread = row(1);
const read = row(2, { unread: false });
const snoozedUnread = row(3, { snoozed_until: "2026-12-01T09:00:00.000Z" });

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
let answer: (response: Response) => void;
/** The server's count, which a read of it answers at once, and how many reads asked for it. */
let count: number;
let countReads: number;
beforeEach(() => {
  // Read again only when made stale, as the app's reads are (query-client.ts).
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  queryClient.setQueryData(keys.inboxCount(), 5);
  count = 5;
  countReads = 0;
  // A write waits for the test's answer; the delta has nothing new.
  fetch = vi.fn((url: string) => {
    if (url.includes("/inbox/count")) {
      countReads += 1;
      return Promise.resolve(json(200, { unread: count }, {}, "3"));
    }
    if (url.includes("/sync/delta"))
      return Promise.resolve(
        json(200, { events: [], rows: [], tombstones: [], sync_id: "3", has_more: false }),
      );
    return new Promise<Response>((resolve) => {
      answer = resolve;
    });
  });
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const mounted: (() => void)[] = [];
/** The Inbox's writes and its badge, as the page shows them. */
function writes() {
  const { result, unmount } = renderHook(
    () => ({ ...useInboxWrites(), badge: useInboxBadge() }),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
  mounted.push(unmount);
  return result;
}
/** The writes sent, a read of the count or the delta aside. */
const writesSent = () =>
  (fetch.mock.calls as [string, RequestInit][]).filter(
    ([url]) => !url.includes("/inbox/count") && !url.includes("/sync/delta"),
  );
const body = () => JSON.parse(writesSent()[0]?.[1].body as string);
/** Waits for the request to leave, as the contract's check comes first. */
const sent = () => vi.waitFor(() => expect(writesSent()).toHaveLength(1));
/** Answers the write, and waits for the count to be read again. */
const settle = (response: Response) =>
  act(async () => {
    const before = countReads;
    answer(response);
    await vi.waitFor(() => expect(countReads).toBeGreaterThan(before));
  });
const accepted = () => json(200, { groups: [] }, {}, "2");
const refused = () => json(422, failure("refused", "Sentinel refused."));

describe("useInboxWrites", () => {
  it("reads the rows unread to the newest notice, the badge down by the unread ones not snoozed, then reads it again", async () => {
    const result = writes();
    act(() => result.current.read([unread, read, snoozedUnread]));
    await sent();
    await vi.waitFor(() => expect(result.current.badge).toBe(4));
    expect(countReads).toBe(0);
    expect(body()).toEqual({
      group_keys: [unread.id, snoozedUnread.id],
      through: snoozedUnread.main.created_at,
    });
    await settle(accepted());
  });

  it("marks rows unread, the badge up by the read ones not snoozed, and reads it again once refused", async () => {
    const result = writes();
    act(() =>
      result.current.unread([read, row(4, { unread: false, snoozed_until: "2026-12-01" })]),
    );
    await sent();
    await vi.waitFor(() => expect(result.current.badge).toBe(6));
    await settle(refused());
  });

  it("sets the badge to 0 as every row is read", async () => {
    const result = writes();
    act(() => result.current.allRead([unread, read]));
    await sent();
    await vi.waitFor(() => expect(result.current.badge).toBe(0));
    expect(body()).toEqual({});
    await settle(accepted());
  });

  it("marks rows done, the badge down by the unread ones not snoozed", async () => {
    const result = writes();
    act(() => result.current.done([unread, read, snoozedUnread]));
    await sent();
    await vi.waitFor(() => expect(result.current.badge).toBe(4));
    expect(body()).toMatchObject({ group_keys: [unread.id, read.id, snoozedUnread.id] });
    await settle(refused());
  });

  it("snoozes rows, the badge down by the unread ones, and unsnoozes them, the badge up", async () => {
    const result = writes();
    act(() => result.current.snooze([unread, read], new Date("2026-12-01T09:00:00.000Z")));
    await sent();
    await vi.waitFor(() => expect(result.current.badge).toBe(4));
    expect(body()).toEqual({
      group_keys: [unread.id, read.id],
      until: "2026-12-01T09:00:00.000Z",
    });
    count = 4;
    await settle(accepted());
    await vi.waitFor(() => expect(result.current.badge).toBe(4));
    fetch.mockClear();
    act(() => result.current.unsnooze([{ ...unread, snoozed_until: "2026-12-01" }, read]));
    await sent();
    await vi.waitFor(() => expect(result.current.badge).toBe(5));
    await settle(accepted());
  });

  it("sends nothing for no rows, nor a read with none unread", async () => {
    const result = writes();
    act(() => {
      result.current.read([read]);
      result.current.unread([]);
      result.current.done([]);
      result.current.snooze([], new Date());
      result.current.unsnooze([]);
    });
    await act(async () => {});
    expect(fetch).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(result.current.badge).toBe(5));
  });
});

describe("the badge while Inbox writes are sent", () => {
  /**
   * The server as the badge meets it: each mark-read lowers its count and moves the feed, answered
   * when the test says; a read of the count answers the count and the feed position as they stand
   * when it is answered, which the test may also hold; the delta answers at once with no rows.
   */
  function inboxServer(count: number) {
    let position = 10;
    const writes: (() => void)[] = [];
    const counts: (() => void)[] = [];
    fetch = vi.fn((url: string) => {
      const path = new URL(url, "http://localhost").pathname.replace(/^\/api\/v\d+/, "");
      if (path === "/sync/delta")
        return Promise.resolve(
          json(200, {
            events: [],
            rows: [],
            tombstones: [],
            sync_id: String(position),
            has_more: false,
          }),
        );
      if (path === "/inbox/count") {
        // As the server stands when the read is made, answered when the test lets it land.
        const made = { unread: count, at: String(position) };
        return new Promise<Response>((resolve) =>
          counts.push(() => resolve(json(200, { unread: made.unread }, {}, made.at))),
        );
      }
      // Applied as it arrives, answered when the test says.
      count -= 1;
      position += 1;
      const at = String(position);
      return new Promise<Response>((resolve) =>
        writes.push(() => resolve(json(200, { groups: [] }, {}, at))),
      );
    });
    vi.stubGlobal("fetch", fetch);
    return { writes, counts };
  }
  /** The Inbox shown, its count read at feed position 10. */
  async function shown(server: { counts: (() => void)[] }) {
    void queryClient.invalidateQueries({ queryKey: keys.inboxCount() });
    const result = writes();
    await vi.waitFor(() => expect(server.counts).toHaveLength(1));
    await act(async () => server.counts.shift()?.());
    return result;
  }
  const flush = () => act(async () => vi.waitFor(() => Promise.resolve()));
  /** Answers what is still waiting, so nothing of this test reaches the next one's server. */
  async function settleAll(server: { writes: (() => void)[]; counts: (() => void)[] }) {
    await vi.waitFor(async () => {
      await act(async () => {
        for (const answer of [...server.writes.splice(0), ...server.counts.splice(0)]) answer();
      });
      expect(queryClient.isMutating()).toBe(0);
      expect(queryClient.isFetching()).toBe(0);
    });
  }

  it("holds the second mark-read's change while the first's read of the count, made before it, lands", async () => {
    const server = inboxServer(5);
    const result = await shown(server);
    act(() => result.current.read([row(1)]));
    await vi.waitFor(() => expect(server.writes).toHaveLength(1));
    // The first is answered, and its read of the count leaves: 4, before the second is made.
    await act(async () => server.writes.shift()?.());
    await vi.waitFor(() => expect(server.counts).toHaveLength(1));
    act(() => result.current.read([row(2)]));
    await vi.waitFor(() => expect(result.current.badge).toBe(3));
    await act(async () => server.counts.shift()?.());
    await flush();
    expect(result.current.badge).toBe(3);
    await settleAll(server);
  });

  it("does not go below a count that already holds the write still being sent (covering)", async () => {
    const server = inboxServer(5);
    const result = await shown(server);
    act(() => result.current.read([row(1)]));
    await vi.waitFor(() => expect(server.writes).toHaveLength(1));
    await act(async () => server.writes.shift()?.());
    // Its read of the count lands with the write in it, before the write stops being sent.
    await vi.waitFor(() => expect(server.counts).toHaveLength(1));
    await act(async () => server.counts.shift()?.());
    expect(result.current.badge).toBe(4);
    await flush();
    expect(result.current.badge).toBe(4);
    await settleAll(server);
  });

  it("sends the second of two quick writes once the first is answered, before its count is read again", async () => {
    const server = inboxServer(5);
    const result = await shown(server);
    act(() => result.current.read([row(1)]));
    await vi.waitFor(() => expect(server.writes).toHaveLength(1));
    act(() => result.current.read([row(2)]));
    await flush();
    expect(server.writes).toHaveLength(1);
    // The first is answered; its echo and its read of the count are still to come.
    await act(async () => server.writes.shift()?.());
    await vi.waitFor(() => expect(server.writes).toHaveLength(1));
    expect(server.counts.length).toBeLessThanOrEqual(1);
    expect(result.current.badge).toBe(3);
    await settleAll(server);
  });

  it("drops a write from the badge the moment its answer shows a count already read holds it", async () => {
    const server = inboxServer(5);
    const result = await shown(server);
    act(() => result.current.read([row(1)]));
    await vi.waitFor(() => expect(server.writes).toHaveLength(1));
    // A read of the count made after the server applied the write lands before the write's answer.
    void queryClient.invalidateQueries({ queryKey: keys.inboxCount() });
    await vi.waitFor(() => expect(server.counts).toHaveLength(1));
    await act(async () => server.counts.shift()?.());
    await vi.waitFor(() => expect(result.current.badge).toBe(3));
    // Its answer, at the position that read was made at: the read held it all along.
    await act(async () => server.writes.shift()?.());
    await flush();
    expect(result.current.badge).toBe(4);
    await settleAll(server);
  });
});
