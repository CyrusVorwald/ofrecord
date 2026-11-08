import type { CaseViewDefinition, ViewRow } from "@ofrecord/schemas";
import { focusManager, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failure, json, PROJECT_ID as projectId } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { uuidv7 } from "./ids";
import { hold, replicaOf } from "./replica";
import type { Session } from "./session";
import { recreated, reverted, useViewWrites, viewList } from "./views";

const reader = "0190a000-0000-7000-8000-0000000000ee";
const session: Session = {
  actor: { id: reader, kind: "member", display_name: "Ada Approver" },
  organization: { id: "o", name: "Example", short_name: null, slug: "example", time_zone: null },
  member: null,
  home: { kind: "inbox", project_slug: null, view_id: null, from: "default" },
  channel: "web",
  permissions: { organization: [], projects: { [projectId]: ["project.read"] } },
};
const definition: CaseViewDefinition = {
  sort: "updated",
  direction: "desc",
  group: "none",
  columns: ["number", "title"],
};
const view = (fields: Partial<ViewRow>): ViewRow => ({
  id: uuidv7(),
  project_id: projectId,
  name: "Mine",
  target: "cases",
  process_id: null,
  object_id: null,
  definition,
  definition_schema_version: 1,
  owner_actor_id: reader,
  is_shared: false,
  created_at: "2026-09-27T10:00:00.000Z",
  updated_at: "2026-09-27T10:00:00.000Z",
  created_by_actor_id: reader,
  may_change: true,
  may_share: false,
  ...fields,
});
const zeta = view({ name: "Zeta" });

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
/** Answers each call in turn; a read of the Views answers Zeta alone. */
const answers = (...queue: (Response | Error | Promise<Response>)[]) => {
  fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET" && url.includes("/views")) {
      return json(200, { items: [zeta], next_cursor: null });
    }
    const next = queue.shift() ?? json(500, failure("internal", "No answer left."));
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetch);
};
const writesSent = () =>
  (fetch.mock.calls as [string, RequestInit | undefined][]).filter(
    ([, init]) => (init?.method ?? "GET") !== "GET",
  );
const keyOf = (call: [string, RequestInit | undefined] | undefined) =>
  (call?.[1]?.headers as Record<string, string> | undefined)?.["idempotency-key"];
/** The Views the store shows, by name: a write changes them there alone. */
const shown = () =>
  [...replicaOf(queryClient).store.collections.view.state.values()].flatMap((row) =>
    row.data ? [row.data as ViewRow] : [],
  );
const listed = () =>
  shown()
    .map((v) => v.name)
    .sort();

function writes() {
  return renderHook(
    () => {
      // The list is observed, as the page observes it, so a write's invalidation reads it again.
      useQuery({ ...viewList(projectId), staleTime: Infinity });
      return useViewWrites(projectId, session);
    },
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  ).result;
}
const create = (name: string) => ({ project_id: projectId, id: uuidv7(), name, definition });

beforeEach(() => {
  focusManager.setFocused(true);
  queryClient = new QueryClient({ defaultOptions: { mutations: { retryDelay: 0 } } });
  const { queryKey } = viewList(projectId);
  queryClient.setQueryData(queryKey, { items: [zeta], next_cursor: null });
  hold(queryClient, queryKey, "view", [{ id: zeta.id, data: zeta }], "1", {
    scope: `project:${projectId}`,
  });
});
afterEach(() => {
  focusManager.setFocused(undefined);
});

describe("saving a view", () => {
  it("shows the new view at once, in name order, and drops it with the read that follows a refusal", async () => {
    let refuse = () => {};
    answers(
      new Promise<Response>((resolve) => {
        refuse = () => resolve(json(403, failure("not_permitted", "You may not save views here.")));
      }),
    );
    const result = writes();
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = result.current.create.mutateAsync(create("Alpha")).catch(() => null);
    });
    await vi.waitFor(() => expect(listed()).toEqual(["Alpha", "Zeta"]));
    refuse();
    await act(async () => {
      await saving;
    });
    await vi.waitFor(() => expect(listed()).toEqual(["Zeta"]));
    await vi.waitFor(() =>
      expect(result.current.create.error?.message).toBe("You may not save views here."),
    );
  });

  it("saves a view whose row the store already holds, as a replay after it came by sync", async () => {
    answers(json(201, zeta));
    const result = writes();
    await act(() => result.current.create.mutateAsync({ ...create("Zeta"), id: zeta.id }));
    expect(writesSent()).toHaveLength(1);
    expect(shown()).toEqual([zeta]);
  });

  it("sends a retry after a lost connection with the key minted for the save", async () => {
    answers(new TypeError("Failed to fetch"), json(201, view({ name: "Alpha" })));
    const result = writes();
    await act(() => result.current.create.mutateAsync(create("Alpha")));
    const [first, second] = writesSent();
    expect(second).toBeDefined();
    expect(keyOf(second)).toBe(keyOf(first));
  });

  it("sends one write after another, so a later one never lands first", async () => {
    let answerFirst = () => {};
    answers(
      new Promise<Response>((resolve) => {
        answerFirst = () => resolve(json(201, view({ name: "Alpha" })));
      }),
      json(201, view({ name: "Beta" })),
    );
    const result = writes();
    act(() => {
      void result.current.create.mutateAsync(create("Alpha"));
      void result.current.create.mutateAsync(create("Beta"));
    });
    await vi.waitFor(() => expect(writesSent()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writesSent()).toHaveLength(1);
    answerFirst();
    await vi.waitFor(() => expect(writesSent()).toHaveLength(2));
    expect(keyOf(writesSent()[1])).not.toBe(keyOf(writesSent()[0]));
  });
});

describe("changing and deleting a view", () => {
  const shared = () => shown().find((v) => v.id === zeta.id)?.is_shared;

  it("shows the change at once, before the server answers", async () => {
    let answer = () => {};
    answers(
      new Promise<Response>((resolve) => {
        answer = () => resolve(json(200, { ...zeta, is_shared: true }));
      }),
    );
    const result = writes();
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = result.current.update.mutateAsync({
        project_id: projectId,
        view_id: zeta.id,
        expected_updated_at: zeta.updated_at,
        is_shared: true,
      });
    });
    await vi.waitFor(() => expect(shared()).toBe(true));
    answer();
    await act(async () => {
      await saving;
    });
  });

  it("drops the view at once, and brings it back with the read that follows a refusal", async () => {
    let refuse = () => {};
    answers(
      new Promise<Response>((resolve) => {
        refuse = () =>
          resolve(json(403, failure("not_permitted", "You may not delete this view.")));
      }),
    );
    const result = writes();
    let deleting: Promise<unknown> = Promise.resolve();
    act(() => {
      deleting = result.current.remove
        .mutateAsync({ project_id: projectId, view_id: zeta.id })
        .catch(() => null);
    });
    await vi.waitFor(() => expect(listed()).toEqual([]));
    refuse();
    await act(async () => {
      await deleting;
    });
    await vi.waitFor(() => expect(listed()).toEqual(["Zeta"]));
  });
});

describe("changing a view twice", () => {
  it("sends a second change before the first's echo with the first's new stamp", async () => {
    // The server stamps each change, and refuses one sent against an older stamp; a read of the
    // Views answers the row as first read, the first change's echo not in it yet.
    let stamp = zeta.updated_at;
    const sent: string[] = [];
    fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/sync/delta"))
        return json(200, { events: [], rows: [], tombstones: [], sync_id: "1", has_more: false });
      if (method === "GET") return json(200, { items: [zeta], next_cursor: null });
      const { expected_updated_at } = JSON.parse(String(init?.body)) as {
        expected_updated_at: string;
      };
      sent.push(expected_updated_at);
      if (expected_updated_at !== stamp)
        return json(409, failure("conflict", "This view changed since you opened it."));
      stamp = new Date(Date.parse(stamp) + 60_000).toISOString();
      return json(200, { ...zeta, updated_at: stamp });
    });
    vi.stubGlobal("fetch", fetch);
    const result = writes();
    const change = (is_shared: boolean) =>
      result.current.update.mutateAsync({
        project_id: projectId,
        view_id: zeta.id,
        expected_updated_at: zeta.updated_at,
        is_shared,
      });
    let both: Promise<unknown> = Promise.resolve();
    act(() => {
      both = Promise.all([change(true), change(false)]);
    });
    await act(async () => {
      await both;
    });
    expect(sent).toEqual([zeta.updated_at, "2026-09-27T10:01:00.000Z"]);
  });
});

describe("a change made against a stamp another device moved", () => {
  it("is sent against the stamp it was pressed on, so the server says the View changed", async () => {
    const eta = view({ name: "Eta" });
    // Another device changed Eta since it was shown here; its echo reached the store.
    const moved = { ...eta, updated_at: "2026-09-27T11:00:00.000Z" };
    hold(
      queryClient,
      viewList(projectId).queryKey,
      "view",
      [
        { id: zeta.id, data: zeta },
        { id: eta.id, data: moved },
      ],
      "2",
      { scope: `project:${projectId}` },
    );
    answers(json(409, failure("conflict", "This view changed since you opened it.")));
    const result = writes();
    let refused: unknown;
    await act(async () => {
      await result.current.update
        .mutateAsync({
          project_id: projectId,
          view_id: eta.id,
          expected_updated_at: eta.updated_at,
          is_shared: true,
        })
        .catch((error: unknown) => {
          refused = error;
        });
    });
    expect(JSON.parse(String(writesSent()[0]?.[1]?.body)).expected_updated_at).toBe(eta.updated_at);
    expect(refused).toBeInstanceOf(Error);
  });
});

describe("undoing a view's write", () => {
  it("makes a deleted view again under its id, with what it held", () => {
    const shared = view({ name: "Team", is_shared: true, process_id: "p1" });
    expect(recreated(shared)).toEqual({
      project_id: projectId,
      id: shared.id,
      name: "Team",
      definition,
      process_id: "p1",
      is_shared: true,
    });
    expect(recreated(view({ name: "Mine" }))).not.toHaveProperty("process_id");
  });

  it("puts back only what a change changed, against the time the change was stored", () => {
    const before = view({ name: "Mine", process_id: "p1" });
    const grouped = { ...definition, group: "process" as const };
    const change = { project_id: projectId, view_id: before.id, definition: grouped };
    expect(reverted(change, before, "2026-10-10T10:00:00.000Z")).toEqual({
      project_id: projectId,
      view_id: before.id,
      expected_updated_at: "2026-10-10T10:00:00.000Z",
      definition,
    });
    const share = { project_id: projectId, view_id: before.id, is_shared: true };
    expect(reverted(share, before, "t")).toEqual({
      project_id: projectId,
      view_id: before.id,
      expected_updated_at: "t",
      is_shared: false,
    });
  });
});
