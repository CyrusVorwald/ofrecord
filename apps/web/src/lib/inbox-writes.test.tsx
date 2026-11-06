import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failure, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import type { InboxRow } from "./inbox";
import { useInboxWrites } from "./inbox-writes";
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
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(keys.inboxCount(), 5);
  fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const writes = () =>
  renderHook(
    () => useInboxWrites(),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  ).result;
const badge = () => queryClient.getQueryData<number>(keys.inboxCount());
const readAgain = () => queryClient.getQueryState(keys.inboxCount())?.isInvalidated ?? false;
const body = () => JSON.parse((fetch.mock.calls[0] as [string, RequestInit])[1].body as string);
/** Waits for the request to leave, as the contract's check comes first. */
const sent = () => vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
const settle = (response: Response) =>
  act(async () => {
    answer(response);
    await vi.waitFor(() => expect(readAgain()).toBe(true));
  });
const accepted = () => json(200, { groups: [] }, {}, "");
const refused = () => json(422, failure("refused", "Sentinel refused."));

describe("useInboxWrites", () => {
  it("reads the rows unread to the newest notice, the badge down by the unread ones not snoozed, then reads it again", async () => {
    const result = writes();
    act(() => result.current.read([unread, read, snoozedUnread]));
    await sent();
    expect(badge()).toBe(4);
    expect(readAgain()).toBe(false);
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
    expect(badge()).toBe(6);
    await settle(refused());
  });

  it("sets the badge to 0 as every row is read", async () => {
    const result = writes();
    act(() => result.current.allRead([unread, read]));
    await sent();
    expect(badge()).toBe(0);
    expect(body()).toEqual({});
    await settle(accepted());
  });

  it("marks rows done, the badge down by the unread ones not snoozed", async () => {
    const result = writes();
    act(() => result.current.done([unread, read, snoozedUnread]));
    await sent();
    expect(badge()).toBe(4);
    expect(body()).toMatchObject({ group_keys: [unread.id, read.id, snoozedUnread.id] });
    await settle(refused());
  });

  it("snoozes rows, the badge down by the unread ones, and unsnoozes them, the badge up", async () => {
    const result = writes();
    act(() => result.current.snooze([unread, read], new Date("2026-12-01T09:00:00.000Z")));
    await sent();
    expect(badge()).toBe(4);
    expect(body()).toEqual({
      group_keys: [unread.id, read.id],
      until: "2026-12-01T09:00:00.000Z",
    });
    await settle(accepted());
    fetch.mockClear();
    queryClient.setQueryData(keys.inboxCount(), 4);
    act(() => result.current.unsnooze([{ ...unread, snoozed_until: "2026-12-01" }, read]));
    await sent();
    expect(badge()).toBe(5);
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
    expect(badge()).toBe(5);
  });
});
