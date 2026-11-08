import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppToaster } from "@/components/toaster";
import { json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { keys } from "./keys";
import { hold, replicaOf } from "./replica";
import { say, UNDO_MS, undoLatest } from "./toasts";
import { useHeldWrite, useUndoableWrite } from "./writes";

// Undo in a toast (docs/client-architecture.md, Toasts and undo): a held write is sent only once
// its toast closes, Undo sends nothing, the page unloading sends it at once, and Ctrl or Cmd with Z
// presses the newest Undo.

const COMMENT = "0190a000-0000-7000-8000-0000000000c1";
const comments = keys.lists("comments", { case_id: "c" });
const deletedComment = {
  id: COMMENT,
  project_id: null,
  case_id: null,
  record_id: null,
  parent_comment_id: null,
  body: null,
  author_actor_id: "a",
  channel: "web" as const,
  deleted_at: "2026-10-10T10:00:00.000Z",
  deleted_by_actor_id: "a",
  edited_at: null,
  created_at: "2026-10-10T09:00:00.000Z",
};

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
const calls = () =>
  (fetch.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
    url,
    method: init.method,
    key: (init.headers as Record<string, string>)["idempotency-key"],
    keepalive: init.keepalive ?? false,
  }));

const wrap = (children: React.ReactNode) => (
  <QueryClientProvider client={queryClient}>
    <AppToaster />
    {children}
  </QueryClientProvider>
);

const held = () =>
  renderHook(
    () =>
      useHeldWrite("delete-comment", {
        invalidates: [comments],
        idOf: (input) => input.comment_id,
      }),
    undefined,
    wrap,
  );

const quieten = () =>
  renderHook(
    () =>
      useUndoableWrite("update-notification-preferences", {
        invalidates: [keys.notificationPreferences()],
        undo: () => ({
          title: "Mentions turned off.",
          revert: (send) =>
            send("update-notification-preferences", { modes: { mentioned: "daily" } }),
        }),
      }),
    undefined,
    wrap,
  );
const preferences = {
  modes: {
    mentioned: "off",
    replied: "daily",
    decided: "off",
    commented: "off",
    checks_ceiling_raised: "daily",
    view_matched: "off",
  },
  always_at_once: [],
  time_zone: null,
  summary_hour: 8,
  time_zone_chosen: false,
};

const pressUndoKey = () => {
  const event = new KeyboardEvent("keydown", {
    key: "z",
    // Ctrl, as off a Mac, which jsdom is; Meta held there too is a key no action names.
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetch = vi.fn(async (url: string) =>
    url.endsWith("/notification-preferences") ? json(200, preferences) : json(200, deletedComment),
  );
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  act(() => undoLatest());
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a held write", () => {
  it("shows at once and sends nothing until its toast has closed, then sends once", async () => {
    const { result, unmount } = held();
    act(() => result.current.hold({ comment_id: COMMENT }, "Deleted your comment"));
    expect(result.current.stateOf(COMMENT)).toEqual({ state: "held" });
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS - 100));
    expect(fetch).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(calls()).toEqual([
      {
        url: `/api/v1/comments/${COMMENT}/delete`,
        method: "POST",
        key: expect.any(String),
        keepalive: false,
      },
    ]);
    await vi.waitFor(() => expect(result.current.stateOf(COMMENT)).toBeUndefined());
    unmount();
  });

  it("is dropped unsent by Undo", async () => {
    const { result, unmount } = held();
    act(() => result.current.hold({ comment_id: COMMENT }, "Deleted your comment"));
    act(() => undoLatest());
    expect(result.current.stateOf(COMMENT)).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(fetch).not.toHaveBeenCalled();
    unmount();
  });

  it("is sent at once as the page hides, and its toast closes with it", async () => {
    const { result, unmount } = held();
    act(() => result.current.hold({ comment_id: COMMENT }, "Deleted your comment"));
    window.dispatchEvent(new Event("pagehide"));
    expect(calls()).toEqual([
      {
        url: `/api/v1/comments/${COMMENT}/delete`,
        method: "POST",
        key: expect.any(String),
        keepalive: true,
      },
    ]);
    // Its toast closed with it (final review C19): a page restored from the back-forward cache
    // offers no Undo of a write already sent, and its toast sends nothing again.
    act(() => undoLatest());
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(document.body.textContent).not.toContain("Undone");
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(calls()).toHaveLength(1);
    await vi.waitFor(() => expect(result.current.stateOf(COMMENT)).toBeUndefined());
    unmount();
  });

  it("shows a refusal by the row, and the comment again", async () => {
    fetch.mockImplementationOnce(async () =>
      json(403, {
        error: { code: "not_permitted", message: "You may not delete it.", request_id: null },
      }),
    );
    const { result, unmount } = held();
    act(() => result.current.hold({ comment_id: COMMENT }, "Deleted your comment"));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    await vi.waitFor(() => expect(result.current.stateOf(COMMENT)?.state).toBe("failed"));
    unmount();
  });
});

describe("a held write in the store", () => {
  const live = {
    ...deletedComment,
    body: "Looks right.",
    deleted_at: null,
    deleted_by_actor_id: null,
  };
  const heldInStore = () =>
    renderHook(
      () =>
        useHeldWrite("delete-comment", {
          invalidates: [comments],
          idOf: (input) => input.comment_id,
          store: {
            model: "comment",
            edit: (store, { comment_id }) =>
              store.update(comment_id, (c) => ({ ...c, ...deletedComment, id: c.id })),
          },
        }),
      undefined,
      wrap,
    );
  const stored = () => replicaOf(queryClient).store.collections.comment.get(COMMENT)?.data;
  beforeEach(() => {
    hold(queryClient, comments, "comment", [{ id: COMMENT, data: live }], "10", {
      scope: "case:c",
    });
  });

  it("hides the comment in the store at once, and Undo puts it back unsent", async () => {
    const { result, unmount } = heldInStore();
    act(() => result.current.hold({ comment_id: COMMENT }, "Deleted your comment"));
    expect(stored()).toMatchObject({ body: null });
    act(() => undoLatest());
    await vi.waitFor(() => expect(stored()).toMatchObject({ body: "Looks right." }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(fetch).not.toHaveBeenCalled();
    unmount();
  });

  it("puts the comment back in the store when the server refuses the send", async () => {
    fetch.mockImplementationOnce(async () =>
      json(403, {
        error: { code: "not_permitted", message: "You may not delete it.", request_id: null },
      }),
    );
    const { result, unmount } = heldInStore();
    act(() => result.current.hold({ comment_id: COMMENT }, "Deleted your comment"));
    expect(stored()).toMatchObject({ body: null });
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    await vi.waitFor(() => expect(result.current.stateOf(COMMENT)?.state).toBe("failed"));
    await vi.waitFor(() => expect(stored()).toMatchObject({ body: "Looks right." }));
    unmount();
  });
});

describe("an undoable write", () => {
  it("says what it did once applied, and Undo sends the write that reverts it", async () => {
    const { result, unmount } = quieten();
    await act(() => result.current.mutateAsync({ modes: { mentioned: "off" } }));
    expect(document.body.textContent).toContain("Mentions turned off.");
    await act(async () => {
      undoLatest();
      await vi.advanceTimersByTimeAsync(10);
    });
    await vi.waitFor(() =>
      expect(calls().map((c) => c.url)).toEqual([
        "/api/v1/notification-preferences",
        "/api/v1/notification-preferences",
      ]),
    );
    unmount();
  });

  it("says Undone with what it undid once the undo is done, as Linear does", async () => {
    const { result, unmount } = quieten();
    await act(() => result.current.mutateAsync({ modes: { mentioned: "off" } }));
    await act(async () => {
      undoLatest();
      await vi.advanceTimersByTimeAsync(10);
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain("Undone"));
    expect(document.body.textContent).toContain("Mentions turned off.");
    unmount();
  });

  it("says nothing more when the undo is refused but why", async () => {
    const { result, unmount } = quieten();
    await act(() => result.current.mutateAsync({ modes: { mentioned: "off" } }));
    fetch.mockImplementationOnce(async () =>
      json(403, {
        error: { code: "not_permitted", message: "You may not change it.", request_id: null },
      }),
    );
    await act(async () => {
      undoLatest();
      await vi.advanceTimersByTimeAsync(10);
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain("You may not change it."));
    expect(document.body.textContent).not.toContain("Undone");
    unmount();
  });

  it("says no Undone when the undo put back only part and said what it left", async () => {
    const { result, unmount } = renderHook(
      () =>
        useUndoableWrite("update-notification-preferences", {
          invalidates: [keys.notificationPreferences()],
          undo: () => ({
            title: "Mentions turned off.",
            revert: async (send) => {
              await send("update-notification-preferences", { modes: { mentioned: "daily" } });
              say("1 of 2 put back.");
              return false;
            },
          }),
        }),
      undefined,
      wrap,
    );
    await act(() => result.current.mutateAsync({ modes: { mentioned: "off" } }));
    await act(async () => {
      undoLatest();
      await vi.advanceTimersByTimeAsync(10);
    });
    await vi.waitFor(() => expect(document.body.textContent).toContain("1 of 2 put back."));
    expect(document.body.textContent).not.toContain("Undone");
    unmount();
  });

  it("is undone by Ctrl or Cmd with Z from the page, and only while its toast is open", async () => {
    const { result, unmount } = quieten();
    expect(pressUndoKey().defaultPrevented).toBe(false);
    await act(() => result.current.mutateAsync({ modes: { mentioned: "off" } }));
    let press: KeyboardEvent | undefined;
    await act(async () => {
      press = pressUndoKey();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(press?.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(calls()).toHaveLength(2));
    // The toast closed with its Undo, so the key undoes nothing more.
    expect(pressUndoKey().defaultPrevented).toBe(false);
    unmount();
  });

  it("offers no Undo once the toast has timed out", async () => {
    const { result, unmount } = quieten();
    await act(() => result.current.mutateAsync({ modes: { mentioned: "off" } }));
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(pressUndoKey().defaultPrevented).toBe(false);
    expect(calls()).toHaveLength(1);
    unmount();
  });

  it("drops an undo whose subject was deleted elsewhere, rather than failing when pressed", async () => {
    const undo = vi.fn();
    let gone = () => {};
    say("View Mine saved", {
      undo,
      until: (callback) => {
        gone = callback;
        return () => {};
      },
    });
    act(() => gone());
    await act(async () => {
      undoLatest();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(undo).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Undone");
  });
});
