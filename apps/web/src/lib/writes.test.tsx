import { toast } from "@ofrecord/ui/components/toast";
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFollow } from "../components/case/follow-button";
import { failure, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { comment, storyCase } from "../testing/stories";
import { keys } from "./keys";
import { hold, replicaOf } from "./replica";
import { type Comment, commentList } from "./tables";
import { undoLatest } from "./toasts";
import {
  answeredAt,
  scopes,
  sendWrite,
  useHeldWrite,
  usePendingValue,
  useUndoableWrite,
  useWrite,
} from "./writes";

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

const write = () =>
  renderHook(
    () => useWrite("mark-case-read", { invalidates: [cases] }),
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
    answers(
      json(200, {
        read_through: read.read_through,
        was_read_through: null,
        was_inbox_read_through: null,
      }),
      json(200, { read_through: "x", was_read_through: null, was_inbox_read_through: null }),
    );
    const result = write();
    await act(() => result.current.mutateAsync(read));
    await act(() => result.current.mutateAsync(read));
    expect(keyOf(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it("sends its one retry after a lost connection with the key it minted", async () => {
    answers(
      new TypeError("Failed to fetch"),
      json(200, {
        read_through: read.read_through,
        was_read_through: null,
        was_inbox_read_through: null,
      }),
    );
    const result = write();
    await act(() => result.current.mutateAsync(read));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("sends its retry the body its first try was resolved to, though what that read has moved", async () => {
    // What `resolve` reads, as a View's stamp in the store, moves after the first try is refused.
    let stamp = "2026-09-27T10:00:00.000Z";
    let resolved = 0;
    const tries = [
      json(503, failure("unavailable", "The server is busy.")),
      json(200, { read_through: stamp, was_read_through: null, was_inbox_read_through: null }),
    ];
    fetch = vi.fn(async () => {
      stamp = "2026-09-27T12:00:00.000Z";
      return tries.shift() as Response;
    });
    vi.stubGlobal("fetch", fetch);
    const result = renderHook(
      () =>
        useWrite("mark-case-read", {
          invalidates: [],
          resolve: (input) => {
            resolved += 1;
            return { ...input, read_through: stamp };
          },
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    await act(() => result.current.mutateAsync(read));
    const bodies = (fetch.mock.calls as [string, RequestInit][]).map(([, init]) => init.body);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(bodies[0] as string).read_through).toBe("2026-09-27T10:00:00.000Z");
    expect(keyOf(1)).toBe(keyOf(0));
    expect(resolved).toBe(1);
  });

  it("is pending until what it invalidates is read again", async () => {
    answers(
      json(200, {
        read_through: read.read_through,
        was_read_through: null,
        was_inbox_read_through: null,
      }),
    );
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
    const result = write();
    let writing: Promise<unknown> = Promise.resolve();
    act(() => {
      writing = result.current.mutateAsync(read);
    });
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

describe("a refused write whose control has gone", () => {
  it("says the server's sentence in a toast, and only once the control has gone", async () => {
    const added = vi.spyOn(toast, "add");
    let refuse = () => {};
    answers(json(403, failure("not_permitted", "Shown at the control.")));
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve(json(403, failure("not_permitted", "You may no longer read it.")));
        }),
    );
    const rendered = renderHook(
      () => useWrite("mark-case-read", { invalidates: [] }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    act(() => {
      rendered.result.current.mutate(read);
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    rendered.unmount();
    refuse();
    await vi.waitFor(() =>
      expect(added).toHaveBeenCalledWith(
        expect.objectContaining({ title: "You may no longer read it." }),
      ),
    );
    added.mockClear();
    const shown = write();
    await act(() => shown.current.mutateAsync(read).catch(() => null));
    expect(added).not.toHaveBeenCalled();
  });
});

describe("useWrite in the store", () => {
  const posted = comment(2);
  const scope = `case:${posted.case_id}`;
  const listKey = commentList({ case_id: posted.case_id as string }).queryKey;
  const writeComment = () =>
    renderHook(
      () =>
        useWrite("create-comment", {
          invalidates: [listKey],
          store: { model: "comment", edit: (store) => store.insert({ ...posted, pending: true }) },
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
  const shown = () => replicaOf(queryClient).store.collections.comment.get(posted.id)?.data;
  const input = { id: posted.id, case_id: posted.case_id as string, body: "x" };

  it("shows a comment at once in the store alone, and rolls it back when refused", async () => {
    queryClient.setQueryData(listKey, { items: [], next_cursor: null, read_through: null });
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
    // The row is written once, in the store; the list's read keeps what the server answered.
    expect(queryClient.getQueryData<{ items: Comment[] }>(listKey)?.items).toEqual([]);
    refuse();
    await act(async () => {
      await writing;
    });
    await vi.waitFor(() => expect(shown()).toBeUndefined());
  });

  it("rolls a refused change back to what a delta brought while it was pending, not to before it", async () => {
    hold(queryClient, listKey, "comment", [{ id: posted.id, data: posted }], "10", { scope });
    let refuse = () => {};
    answers();
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve(json(403, failure("not_permitted", "You may not edit this.")));
        }),
    );
    const save = renderHook(
      () =>
        useWrite("update-comment", {
          invalidates: [],
          store: {
            model: "comment",
            edit: (store, { comment_id, body }) =>
              store.update(comment_id, (c) => ({ ...c, body, saving: true as const })),
          },
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = save.current.mutateAsync({ comment_id: posted.id, body: "mine" }).catch(() => null);
    });
    await vi.waitFor(() => expect(shown()).toMatchObject({ body: "mine", saving: true }));
    const deleted = { ...posted, body: null, deleted_at: "2026-09-27T11:00:00.000Z" };
    replicaOf(queryClient).store.apply({
      rows: [{ model: "comment", id: posted.id, data: deleted }],
      tombstones: [],
      sync_id: "11",
    });
    refuse();
    await act(async () => {
      await saving;
    });
    await vi.waitFor(() => expect(shown()).toEqual(deleted));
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

  // Linear rolled a refused write back to the snapshot it took when sending, though another
  // client's change had landed meanwhile, and showed the stale value until a reload. The store keeps
  // synced rows apart from a write's own change, so a refusal shows the server's row as it is now.
  it("shows the server's current row, not the one before the write, when a write is refused after a delta", async () => {
    const was = comment(3, { body: "As it was." });
    const theirs = {
      ...was,
      body: "Changed by someone else.",
      edited_at: "2026-09-27T10:00:00.000Z",
    };
    const list = commentList({ case_id: was.case_id as string }).queryKey;
    hold(queryClient, list, "comment", [{ id: was.id, data: was }], "10", { scope });
    let refuse = () => {};
    answers();
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve(json(409, failure("conflict", "The comment changed.")));
        }),
    );
    const result = renderHook(
      () =>
        useWrite("update-comment", {
          invalidates: [],
          store: {
            model: "comment",
            edit: (store, input) =>
              store.update(input.comment_id, (c) => ({ ...c, body: input.body })),
          },
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    const row = () => replicaOf(queryClient).store.collections.comment.get(was.id)?.data;
    let writing: Promise<unknown> = Promise.resolve();
    act(() => {
      writing = result.current
        .mutateAsync({ comment_id: was.id, body: "Mine." } as never)
        .catch(() => null);
    });
    await vi.waitFor(() => expect(row()).toMatchObject({ body: "Mine." }));
    // Another client's change arrives while the write is out.
    act(() => {
      replicaOf(queryClient).store.apply({
        rows: [{ model: "comment", id: was.id, data: theirs }],
        tombstones: [],
        sync_id: "11",
      } as never);
    });
    refuse();
    await act(async () => {
      await writing;
    });
    await vi.waitFor(() => expect(row()).toEqual(theirs));
  });

  it("shows the server's current row once a held delete is undone after a delta", async () => {
    const was = comment(4, { body: "As it was." });
    const theirs = { ...was, body: "Changed by someone else." };
    const list = commentList({ case_id: was.case_id as string }).queryKey;
    hold(queryClient, list, "comment", [{ id: was.id, data: was }], "20", { scope });
    answers();
    const result = renderHook(
      () =>
        useHeldWrite("delete-comment", {
          invalidates: [],
          idOf: (input) => input.comment_id,
          store: {
            model: "comment",
            edit: (store, { comment_id }) =>
              store.update(comment_id, (c) => ({ ...(c as Comment), deleted_at: "now" })),
          },
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    const row = () => replicaOf(queryClient).store.collections.comment.get(was.id)?.data;
    act(() => result.current.hold({ comment_id: was.id } as never, "Comment deleted"));
    await vi.waitFor(() => expect(row()).toMatchObject({ deleted_at: "now" }));
    act(() => {
      replicaOf(queryClient).store.apply({
        rows: [{ model: "comment", id: was.id, data: theirs }],
        tombstones: [],
        sync_id: "21",
      } as never);
    });
    await act(async () => {
      undoLatest();
    });
    await vi.waitFor(() => expect(row()).toEqual(theirs));
    // Undo sent nothing.
    expect(fetch).not.toHaveBeenCalled();
  });
});

/** Each request waits until the test answers it; `requests` lists them in the order sent. */
function held() {
  const requests: { url: string; answer: (response: Response) => void }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        new Promise<Response>((answer) => {
          requests.push({ url, answer });
        }),
    ),
  );
  return requests;
}
const followed = (following: boolean) => json(200, { case_id: read.case_id, following }, {}, "0");
const onCase = { project_id: read.project_id, case_id: read.case_id };
const FOLLOW = `/api/v1/projects/${read.project_id}/cases/${read.case_id}/follow`;
const UNFOLLOW = `/api/v1/projects/${read.project_id}/cases/${read.case_id}/unfollow`;
/** Lets every pending promise and timer of the moment run. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe("writes to one row of the reader's", () => {
  it("follow then unfollow reach the server in the order pressed", async () => {
    const requests = held();
    const detail = storyCase({ following: false });
    const at = `/api/v1/projects/${detail.case.project_id}/cases/${detail.case.id}`;
    const result = renderHook(
      () => useFollow(detail),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    act(() => result.current.toggle(false));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    // Unfollow is pressed while Follow is still on its way: it waits for Follow's answer.
    act(() => result.current.toggle(false));
    await settle();
    expect(requests).toHaveLength(1);
    await act(async () => {
      requests[0]?.answer(followed(true));
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((r) => r.url)).toEqual([`${at}/follow`, `${at}/unfollow`]);
    requests[1]?.answer(followed(false));
  });

  it("send an Undo in its write's queue, so a later write to the row waits for it", async () => {
    const requests = held();
    const result = renderHook(
      () =>
        useUndoableWrite("follow-case", { invalidates: [], scope: scopes.follow(read.case_id) }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.sendSaying(onCase, {
        title: "Following",
        revert: (send) => send("unfollow-case", onCase),
      });
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => {
      requests[0]?.answer(followed(true));
      await first;
    });
    // Undo is pressed and its request held; the reader follows the case again meanwhile.
    await act(async () => {
      undoLatest();
    });
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    act(() => result.current.mutate(onCase));
    await settle();
    expect(requests).toHaveLength(2);
    await act(async () => {
      requests[1]?.answer(followed(false));
    });
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    expect(requests.map((r) => r.url)).toEqual([FOLLOW, UNFOLLOW, FOLLOW]);
    requests[2]?.answer(followed(true));
  });
});

describe("usePendingValue", () => {
  it("shows nothing for an undo's write, which is sent with no input of its own", async () => {
    const requests = held();
    const scope = scopes.follow(read.case_id);
    const result = renderHook(
      () => usePendingValue<typeof onCase>(scope),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    let sent: Promise<unknown> = Promise.resolve();
    act(() => {
      sent = sendWrite(queryClient, "unfollow-case", onCase, { invalidates: [], scope });
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(result.current).toEqual([]);
    await act(async () => {
      requests[0]?.answer(followed(false));
      await sent;
    });
  });

  it("knows where a write was answered by the input it was made with, though it went resolved", async () => {
    answers(
      json(
        200,
        { read_through: read.read_through, was_read_through: null, was_inbox_read_through: null },
        {},
        "7",
      ),
    );
    const result = renderHook(
      () =>
        useWrite("mark-case-read", {
          invalidates: [],
          resolve: (input) => ({ ...input, read_through: "2026-09-27T11:00:00.000Z" }),
        }),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    const made = { ...read };
    await act(() => result.current.mutateAsync(made));
    expect(answeredAt(made)).toBe("7");
  });

  it("shows a write still settling outside its scope to its own client alone, not a new reader's", async () => {
    answers(
      json(
        200,
        { read_through: read.read_through, was_read_through: null, was_inbox_read_through: null },
        {},
        "7",
      ),
    );
    const scope = "settling-test";
    const wrap = (client: QueryClient) => (children: React.ReactNode) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    // What the write invalidates is observed and its read never lands, so the write stays settling.
    const first = renderHook(
      () => {
        useQuery({ queryKey: cases, queryFn: () => new Promise<never>(() => {}) });
        return {
          write: useWrite("mark-case-read", { invalidates: [cases], scope, releaseOnAnswer: true }),
          pending: usePendingValue(scope),
        };
      },
      undefined,
      wrap(queryClient),
    ).result;
    const made = { ...read };
    await act(() => first.current.write.mutateAsync(made));
    await vi.waitFor(() => expect(first.current.pending).toEqual([made]));
    const next = new QueryClient();
    const other = renderHook(() => usePendingValue(scope), undefined, wrap(next)).result;
    expect(other.current).toEqual([]);
    next.clear();
  });
});
