import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { assignmentRow, caseRow, comment, PROJECT_ID, people, session } from "@/testing/stories";
import { keys } from "./keys";
import { caseMeets, hold, keeps, needsRead, overlay, replicaOf, useStoredRows } from "./replica";
import type { Held } from "./store";
import { PULL_MS } from "./sync";
import { cases, workList } from "./tables";
import { workParams } from "./work";

const waitingList = workList(workParams({}));

const one = caseRow(1);
const params = { project_id: PROJECT_ID };
const held = <T extends { id: string }>(
  data: T | null,
  id = data?.id ?? "",
  scope: string | null = null,
): Held => ({ id, at: "1", scope, data }) as Held;

describe("caseMeets", () => {
  it("judges the filters a case's row says by equality, as list-cases does, and no text search", () => {
    expect(caseMeets({ ...params, final_state: "active" }, one)).toBe(true);
    expect(caseMeets({ final_state: "active" }, { ...one, final_state: "approved" })).toBe(false);
    expect(caseMeets({ final_state: "approved" }, { ...one, final_state: "approved" })).toBe(true);
    expect(caseMeets({ project_id: "other" }, one)).toBe(false);
    expect(caseMeets({ q: "TITLE 1" }, one)).toBe(true);
    expect(caseMeets({ q: "nothing like it" }, one)).toBe(true);
    expect(caseMeets({ q: "1" }, one)).toBe(true);
    expect(caseMeets({ q: "2" }, one)).toBe(false);
  });
});

describe("keeps", () => {
  it("keeps an open assignment and drops a closed one", () => {
    expect(keeps("assignment", {}, assignmentRow(1))).toBe(true);
    expect(keeps("assignment", {}, assignmentRow(1, { status: "completed" }))).toBe(false);
  });
});

describe("a searched list", () => {
  it("a row of a list searched 'furniture pinecrest' is kept after a change and the list is read again", () => {
    // The server finds a case by words in any order, a Party's name, a requirement and whom it
    // waits on; the client sees only the row, so it keeps the row and asks the server again.
    const searched = { project_id: PROJECT_ID, q: "furniture pinecrest" };
    const before = { ...one, title: "Pinecrest Furniture" };
    const after = { ...before, title: "Pinecrest Furniture, renewed" };
    expect(keeps("case", searched, after)).toBe(true);
    expect(overlay("case", [before], [held(after)], { params: searched }).rows).toEqual([after]);
    expect(needsRead("case", searched, { before, after }, true)).toBe(true);
  });
});

describe("needsRead", () => {
  it("changes a case shown in place when the client can judge the list", () => {
    const after = { ...one, title: "Renamed" };
    expect(
      needsRead("case", { ...params, final_state: "active" }, { before: one, after }, true),
    ).toBe(false);
  });

  it("hides, unread, a case shown that no longer meets the list", () => {
    const after = { ...one, final_state: "approved" as const };
    expect(needsRead("case", { final_state: "active" }, { before: one, after }, true)).toBe(false);
  });

  it("reads a list again for a filter only the server can judge", () => {
    const after = { ...one, title: "Renamed" };
    expect(needsRead("case", { assignee_actor_id: "me" }, { before: one, after }, true)).toBe(true);
    expect(needsRead("case", { overdue: true }, { before: one, after }, true)).toBe(true);
  });

  it("reads a grouped list again when a case changes group", () => {
    const after = { ...one, final_state: "approved" as const };
    expect(needsRead("case", { group: "final_state" }, { before: one, after }, true)).toBe(true);
    expect(needsRead("case", { group: "final_state" }, { before: one, after: one }, true)).toBe(
      false,
    );
  });

  it("reads a list again for a case that may have joined it, and not for one that cannot", () => {
    expect(needsRead("case", params, { before: undefined, after: one }, false)).toBe(true);
    expect(needsRead("case", { q: "2" }, { before: undefined, after: one }, false)).toBe(false);
    // Only the server judges a text search, so a case not shown may have joined it.
    expect(
      needsRead("case", { q: "nothing like it" }, { before: undefined, after: one }, false),
    ).toBe(true);
    expect(needsRead("case", params, { before: one, after: null }, true)).toBe(false);
  });

  it("hides a decided assignment unread, and reads My work again for one that may be the reader's", () => {
    const mine = assignmentRow(1, { assignee_actor_id: "me", assignee_role: null });
    const closed = { ...mine, status: "completed" as const };
    expect(needsRead("assignment", {}, { before: mine, after: closed }, true, "me")).toBe(false);
    expect(needsRead("assignment", {}, { before: undefined, after: mine }, false, "me")).toBe(true);
    const others = { ...mine, assignee_actor_id: "someone else" };
    expect(needsRead("assignment", {}, { before: undefined, after: others }, false, "me")).toBe(
      false,
    );
    // A pool of the reader alone offers no claim (only-you), and may still be theirs.
    const alone = assignmentRow(3, { assignee_role: "Approver", claimable: false });
    expect(needsRead("assignment", {}, { before: undefined, after: alone }, false, "me")).toBe(
      true,
    );
    // Whose it is changed: only the server says whether it is still the reader's.
    const taken = assignmentRow(2, { claimable: true });
    expect(
      needsRead(
        "assignment",
        {},
        { before: taken, after: { ...taken, claimable: false, claimed_by: "x" } },
        true,
        "me",
      ),
    ).toBe(true);
  });
});

describe("My work's filters in the store", () => {
  const mine = assignmentRow(1, { assignee_actor_id: "me", assignee_role: null });
  const params = { mine: true, sort: "due", process_id: mine.process_id };

  it("keeps a held row only while it meets the list's filters", () => {
    expect(keeps("assignment", params, mine)).toBe(true);
    expect(keeps("assignment", params, { ...mine, process_id: "elsewhere" })).toBe(false);
    expect(keeps("assignment", { due: "overdue" }, mine)).toBe(false);
    expect(keeps("assignment", { due: "overdue" }, { ...mine, overdue: true })).toBe(true);
  });

  it("reads a filtered list again only for an entrant that meets its filters", () => {
    const entrant = (after: typeof mine) =>
      needsRead("assignment", params, { before: undefined, after }, false, "me");
    expect(entrant(mine)).toBe(true);
    // One the filters exclude stays out without asking the server.
    expect(entrant({ ...mine, process_id: "elsewhere" })).toBe(false);
    expect(
      needsRead(
        "assignment",
        { requirement_name: "Other" },
        { before: undefined, after: mine },
        false,
        "me",
      ),
    ).toBe(false);
  });

  it("hides a shown row a change takes out of the filters, unread, and reads again for a moved deadline", () => {
    const left = { ...mine, process_id: "elsewhere" };
    expect(needsRead("assignment", params, { before: mine, after: left }, true, "me")).toBe(false);
    expect(overlay("assignment", [mine], [held(left)], { params })).toEqual({
      rows: [],
      hidden: 1,
    });
    const moved = { ...mine, due_at: "2026-10-20T00:00:00.000Z" };
    expect(needsRead("assignment", params, { before: mine, after: moved }, true, "me")).toBe(true);
    expect(
      needsRead(
        "assignment",
        { ...params, sort: "opened" },
        { before: mine, after: moved },
        true,
        "me",
      ),
    ).toBe(false);
  });
});

describe("overlay", () => {
  it("shows each row as the store holds it, in the list's order, and hides what left", () => {
    const two = caseRow(2);
    const three = caseRow(3);
    const { rows, hidden } = overlay(
      "case",
      [one, two, three],
      [
        held({ ...one, title: "Renamed" }),
        held(null, two.id),
        held({ ...three, final_state: "approved" }),
      ],
      { params: { final_state: "active" } },
    );
    expect(rows.map((r) => r.title)).toEqual(["Renamed"]);
    expect(hidden).toBe(2);
  });

  it("shows a read's rows as read while the store holds none of them", () => {
    expect(overlay("case", [one], []).rows).toEqual([one]);
  });

  it("follows a whole list with the rows its scope gained, by when they were made", () => {
    const first = comment(1);
    const later = comment(3);
    const posted = comment(2);
    const scope = `case:${first.case_id}`;
    const { rows } = overlay(
      "comment",
      [first],
      [held(later, later.id, scope), held(posted, posted.id, scope)],
      {
        scope,
      },
    );
    expect(rows.map((r) => r.id)).toEqual([first.id, posted.id, later.id]);
  });
});

describe("replicaOf", () => {
  let queryClient: QueryClient;
  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => {
    replicaOf(queryClient).sync.stop();
    queryClient.clear();
    vi.useRealTimers();
  });

  /** A list in the cache as its read answered it, held in the store at `at`. */
  function seed<T extends { id: string }>(
    options: { queryKey: readonly unknown[] },
    items: T[],
    at = "10",
  ) {
    const query = queryClient.getQueryCache().build(queryClient, options as never);
    query.setData({
      pages: [{ items, next_cursor: null, total: items.length }],
      pageParams: [undefined],
    });
    hold(
      queryClient,
      options.queryKey,
      waitingList === options ? "assignment" : "case",
      items.map((data) => ({ id: data.id, data })) as never,
      at,
    );
    return query;
  }

  /** The delta reads answer in turn. */
  const deltas = (...answers: unknown[]) => {
    const fetch = vi.fn(async () => json(200, answers.shift()));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const delta = (sync_id: string, more = {}) => ({
    events: [],
    rows: [],
    tombstones: [],
    sync_id,
    has_more: false,
    ...more,
  });

  it("reads a list again only for a row that may have joined it", async () => {
    const list = cases.infiniteListOptions({ ...params, final_state: "active" });
    seed(list, [one]);
    const stale = () => queryClient.getQueryState(list.queryKey)?.isInvalidated;
    const fetch = deltas(
      delta("11", { rows: [{ model: "case", id: one.id, data: { ...one, title: "Renamed" } }] }),
      delta("12", { rows: [{ model: "case", id: caseRow(2).id, data: caseRow(2) }] }),
    );
    const { sync, store } = replicaOf(queryClient);
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(store.get("case", one.id)?.data?.title).toBe("Renamed");
    expect(stale()).toBe(false);
    sync.notify("12");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(stale()).toBe(true);
  });

  it("checks every row held again after a role changes: those shown are read, the rest let go", async () => {
    const shown = cases.infiniteListOptions(params);
    const left = cases.infiniteListOptions({ ...params, final_state: "active" });
    const two = caseRow(2);
    seed(shown, [one]);
    seed(left, [two]);
    const observer = new QueryObserver(queryClient, {
      ...shown,
      queryFn: () => new Promise<never>(() => {}),
      staleTime: Number.POSITIVE_INFINITY,
    });
    const stop = observer.subscribe(() => {});
    const loading = cases.infiniteListOptions({ ...params, final_state: "closed" });
    void queryClient.prefetchInfiniteQuery({
      ...loading,
      queryFn: () => new Promise<never>(() => {}),
    });
    deltas(
      delta("11", {
        events: [
          {
            id: "e",
            sync_id: "11",
            type: "role_grant.changed",
            subject_id: "s",
            project_id: null,
            case_id: null,
            occurred_at: "2026-10-10T10:00:00.000Z",
            payload: {},
          },
        ],
      }),
    );
    const { sync, store } = replicaOf(queryClient);
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(queryClient.getQueryState(shown.queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(left.queryKey)).toBeUndefined();
    // A read on its way for a page not yet shown, as a loader's, is kept, marked to be read again.
    expect(queryClient.getQueryState(loading.queryKey)).toMatchObject({
      fetchStatus: "fetching",
      isInvalidated: true,
    });
    // The list no longer cached lets go of its row.
    expect(store.get("case", two.id)).toBeUndefined();
    expect(store.get("case", one.id)).toBeDefined();
    stop();
  });

  it("checks again only the reads of the Project a grant is in, and those no Project bounds", async () => {
    const here = cases.infiniteListOptions(params);
    seed(here, [one]);
    const observer = new QueryObserver(queryClient, {
      ...here,
      queryFn: () => new Promise<never>(() => {}),
      staleTime: Number.POSITIVE_INFINITY,
    });
    const stop = observer.subscribe(() => {});
    const granted = (sync_id: string, project_id: string) => ({
      id: `e${sync_id}`,
      sync_id,
      type: "role_grant.changed",
      subject_id: "s",
      project_id: null,
      case_id: null,
      occurred_at: "2026-10-10T10:00:00.000Z",
      payload: { actor_id: "someone", project_id },
    });
    deltas(
      delta("11", { events: [granted("11", "0190a000-0000-7000-8000-00000000ffff")] }),
      delta("12", { events: [granted("12", PROJECT_ID)] }),
    );
    const { sync } = replicaOf(queryClient);
    // A grant in another Project: this Project's list holds nothing it could change.
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(queryClient.getQueryState(here.queryKey)?.isInvalidated).toBe(false);
    // A grant in this one: its list is read again.
    sync.notify("12");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(queryClient.getQueryState(here.queryKey)?.isInvalidated).toBe(true);
    stop();
  });

  it("reads a case list again for the reader's own grant in its Project, not another member's", async () => {
    // A row's summary.may_remind follows the reader's own grants alone, so only those read it again.
    queryClient.setQueryData(keys.session(), session());
    const here = cases.infiniteListOptions(params);
    seed(here, [one]);
    const observer = new QueryObserver(queryClient, {
      ...here,
      queryFn: () => new Promise<never>(() => {}),
      staleTime: Number.POSITIVE_INFINITY,
    });
    const stop = observer.subscribe(() => {});
    const granted = (sync_id: string, actor_id: string) => ({
      id: `e${sync_id}`,
      sync_id,
      type: "role_grant.changed",
      subject_id: "s",
      project_id: null,
      case_id: null,
      occurred_at: "2026-10-10T10:00:00.000Z",
      payload: { actor_id, project_id: PROJECT_ID },
    });
    deltas(
      delta("11", { events: [granted("11", "someone")] }),
      delta("12", { events: [granted("12", people.ada.id)] }),
    );
    const { sync } = replicaOf(queryClient);
    // Another member's grant in this Project changes nothing in the reader's list.
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(queryClient.getQueryState(here.queryKey)?.isInvalidated).toBe(false);
    // The reader's own grant here may change who may remind: the list is read again.
    sync.notify("12");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(queryClient.getQueryState(here.queryKey)?.isInvalidated).toBe(true);
    stop();
  });

  it("empties the store and reads every replicated list again when the feed answers reset", async () => {
    const list = cases.infiniteListOptions(params);
    seed(list, [one]);
    deltas(delta("5", { reset: true }));
    const { sync, store } = replicaOf(queryClient);
    sync.notify("11");
    await vi.advanceTimersByTimeAsync(PULL_MS);
    expect(store.size()).toBe(0);
    expect(sync.cursor).toBeUndefined();
    expect(queryClient.getQueryState(list.queryKey)?.isInvalidated).toBe(true);
  });
});

describe("useStoredRows", () => {
  it("useHeld returns the held rows by id and scope and updates on a change", () => {
    const queryClient = new QueryClient();
    const { store } = replicaOf(queryClient);
    const wrap = (children: ReactNode) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    // A case held by id, and a subject's comments held as a whole list under its scope.
    hold(queryClient, ["cases"], "case", [{ id: one.id, data: one }], "1");
    const first = comment(1);
    const scope = `case:${first.case_id}`;
    hold(queryClient, ["comments"], "comment", [{ id: first.id, data: first }], "1", { scope });
    const cases = renderHook(() => useStoredRows("case", [one]), undefined, wrap);
    const comments = renderHook(
      () => useStoredRows("comment", [first], { scope }),
      undefined,
      wrap,
    );
    expect(cases.result.current.rows).toEqual([one]);
    expect(comments.result.current.rows).toEqual([first]);
    // A change to the case, and a comment new to the scope, reach the lists that hold them.
    const renamed = { ...one, title: "Renamed" };
    const posted = comment(2);
    act(() => {
      store.apply({
        rows: [
          { model: "case", id: one.id, data: renamed },
          { model: "comment", id: posted.id, data: posted },
        ],
        tombstones: [],
        sync_id: "2",
      } as never);
    });
    expect(cases.result.current.rows).toEqual([renamed]);
    expect(comments.result.current.rows.map((row) => row.id)).toEqual([first.id, posted.id]);
    cases.unmount();
    comments.unmount();
    queryClient.clear();
  });

  it("drops a row that left the scope, hides one the delta tombstoned, and lets go on unmount", () => {
    const queryClient = new QueryClient();
    const { store } = replicaOf(queryClient);
    const wrap = (children: ReactNode) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const subscribe = vi.spyOn(store.collections.comment, "subscribeChanges");
    hold(queryClient, ["cases"], "case", [{ id: one.id, data: one }], "1");
    const first = comment(1);
    const scope = `case:${first.case_id}`;
    hold(queryClient, ["comments"], "comment", [{ id: first.id, data: first }], "1", { scope });
    const cases = renderHook(() => useStoredRows("case", [one]), undefined, wrap);
    const comments = renderHook(
      () => useStoredRows("comment", [first], { scope }),
      undefined,
      wrap,
    );
    const posted = comment(2);
    const apply = (delta: object) => act(() => void store.apply(delta as never));
    apply({
      rows: [{ model: "comment", id: posted.id, data: posted }],
      tombstones: [],
      sync_id: "2",
    });
    expect(comments.result.current.rows.map((row) => row.id)).toEqual([first.id, posted.id]);
    // Moved to another case's comments, it leaves this list's scope.
    const moved = { ...posted, case_id: "0190a000-0000-7000-8000-00000000ffff" };
    apply({
      rows: [{ model: "comment", id: posted.id, data: moved }],
      tombstones: [],
      sync_id: "3",
    });
    expect(comments.result.current.rows.map((row) => row.id)).toEqual([first.id]);
    // A tombstone empties the case's row, which leaves the list unread.
    apply({ rows: [], tombstones: [{ model: "case", id: one.id }], sync_id: "4" });
    expect(cases.result.current).toEqual({ rows: [], hidden: 1 });
    const unsubscribe = vi.spyOn(subscribe.mock.results[0]?.value, "unsubscribe");
    comments.unmount();
    expect(unsubscribe).toHaveBeenCalled();
    cases.unmount();
    queryClient.clear();
  });
});
