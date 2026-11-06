import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InboxRow } from "@/lib/inbox";
import { renderHook } from "@/testing/render-hook";
import { DWELL_MS, useDwellRead } from "./use-dwell-read";

const row = (over: Partial<InboxRow> = {}): InboxRow => ({
  id: "case:c1",
  case: {
    id: "c1",
    project_id: "p1",
    number: 1,
    title: "Atlas Fleet Services",
    process_name: "Purchase request",
    state: "active",
    overdue: false,
  },
  main: {
    id: "n1",
    kind: "assigned",
    created_at: "2026-10-10T10:00:00.000Z",
    unread: true,
    actor: { id: "a1", name: "Riley Requester", kind: "member" },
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
  moved_to_inbox_at: "2026-10-10T10:00:00.000Z",
  marked_unread_at: null,
  ...over,
});

describe("the dwell that reads the chosen row", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const dwell = () => act(() => vi.advanceTimersByTime(DWELL_MS));

  it("sends the mark once, even while the server answers the row still unread", () => {
    const read = vi.fn();
    const { rerender } = renderHook(({ r }: { r: InboxRow }) => useDwellRead(r, read), {
      r: row(),
    });
    dwell();
    expect(read).toHaveBeenCalledTimes(1);
    // The row reads as read at once, then the answer comes back still unread, as a notice stamped
    // ahead of the server's clock did; it flips twice over.
    for (let i = 0; i < 2; i++) {
      rerender({ r: row({ unread: false }) });
      rerender({ r: row() });
      dwell();
    }
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("sends again for a newer notice", () => {
    const read = vi.fn();
    const { rerender } = renderHook(({ r }: { r: InboxRow }) => useDwellRead(r, read), {
      r: row(),
    });
    dwell();
    const newer = row().main;
    rerender({
      r: row({ others: [{ ...newer, id: "n2", created_at: "2026-10-10T11:00:00.000Z" }] }),
    });
    dwell();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not send before the dwell, or for a read row", () => {
    const read = vi.fn();
    const { rerender } = renderHook(({ r }: { r: InboxRow }) => useDwellRead(r, read), {
      r: row({ unread: false }),
    });
    dwell();
    rerender({ r: row() });
    act(() => vi.advanceTimersByTime(DWELL_MS - 1));
    expect(read).not.toHaveBeenCalled();
  });

  /** The row chosen and read, as the dwell leaves it, then whatever comes next. */
  const chosenAndRead = (read: () => void) => {
    const hook = renderHook(({ r }: { r: InboxRow }) => useDwellRead(r, read), { r: row() });
    dwell();
    hook.rerender({ r: row({ unread: false }) });
    return hook;
  };

  it("keeps a row marked unread here unread, though the server's clock is behind the browser's", () => {
    const read = vi.fn();
    const { rerender } = chosenAndRead(read);
    // u: the store marks it at once, then the server's answer stamps it 10 s behind this clock.
    rerender({ r: row({ marked_unread_at: new Date().toISOString() }) });
    rerender({ r: row({ marked_unread_at: new Date(Date.now() - 10_000).toISOString() }) });
    dwell();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps a row marked unread here unread, though the server answers after 700 ms", () => {
    const read = vi.fn();
    const { rerender } = chosenAndRead(read);
    const pressed = new Date().toISOString();
    rerender({ r: row({ marked_unread_at: pressed }) });
    // The server stamped the mark as it took it, and its answer reaches the page 700 ms later.
    act(() => vi.advanceTimersByTime(700));
    rerender({ r: row({ marked_unread_at: new Date(Date.parse(pressed) + 5).toISOString() }) });
    dwell();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps a row marked unread on another device unread while it stays chosen here", () => {
    const read = vi.fn();
    const { rerender } = chosenAndRead(read);
    // Heard from the other device, stamped there a while ago.
    rerender({ r: row({ marked_unread_at: new Date(Date.now() - 5_000).toISOString() }) });
    dwell();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reads a row marked unread once it is chosen afresh", () => {
    const read = vi.fn();
    const { rerender } = chosenAndRead(read);
    const marked = row({ marked_unread_at: new Date(Date.now() - 5_000).toISOString() });
    rerender({ r: marked });
    dwell();
    const other = row();
    rerender({ r: { ...other, id: "case:c2", case: other.case && { ...other.case, id: "c2" } } });
    dwell();
    rerender({ r: marked });
    dwell();
    expect(read.mock.calls.map(([rows]) => rows[0].id)).toEqual(["case:c1", "case:c2", "case:c1"]);
  });

  it("reads a held row once a newer notice comes", () => {
    const read = vi.fn();
    const { rerender } = chosenAndRead(read);
    const marked_unread_at = new Date(Date.now() - 5_000).toISOString();
    rerender({ r: row({ marked_unread_at }) });
    dwell();
    expect(read).toHaveBeenCalledTimes(1);
    const newer = { ...row().main, id: "n2", created_at: "2026-10-10T11:00:00.000Z" };
    rerender({ r: row({ marked_unread_at, others: [newer] }) });
    dwell();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads a row marked unread while another was chosen once it is chosen", () => {
    const read = vi.fn();
    const other = row();
    const { rerender } = renderHook(({ r }: { r: InboxRow }) => useDwellRead(r, read), {
      r: { ...other, id: "case:c2", unread: false },
    });
    dwell();
    rerender({ r: row({ marked_unread_at: new Date(Date.now() - 5_000).toISOString() }) });
    dwell();
    expect(read.mock.calls.map(([rows]) => rows[0].id)).toEqual(["case:c1"]);
  });
});
