import type { PageDoc } from "@ofrecord/schemas";
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "@/lib/api";
import { keys } from "@/lib/keys";
import { slotIfAny } from "@/lib/outbox";
import { type PageDetail, SAVE_AFTER_MS } from "@/lib/pages";
import { say } from "@/lib/toasts";
import { renderHook } from "@/testing/render-hook";
import type { PageEditorHandle } from "./page-editor";
import { clearKeptAfterClose, usePageWriting } from "./use-page-writing";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  apiFetch: vi.fn(),
}));
vi.mock("@/lib/toasts", () => ({ say: vi.fn() }));

const doc = (text: string): PageDoc => ({
  type: "doc",
  content: [{ type: "paragraph", attrs: { id: "b1" }, content: [{ type: "text", text }] }],
});
const textOf = (d: PageDoc | null | undefined) => {
  const block = d?.content[0];
  const inline = block && "content" in block ? block.content?.[0] : undefined;
  return inline && "text" in inline ? inline.text : undefined;
};

const ME = "0190a000-0000-7000-8000-0000000000e1";
/** Someone else, who may hold the writer's place. */
const OTHER = "0190a000-0000-7000-8000-0000000000e2";
const at = {
  project_id: "0190a000-0000-7000-8000-0000000000a1",
  case_id: "0190a000-0000-7000-8000-0000000000c1",
  page_id: "0190a000-0000-7000-8000-0000000000f1",
};

/**
 * What a save does on the fake server: lands; lands with its answer lost; never arrives; fails;
 * waits to be let go; meets someone else's save first; meets someone else in the writer's place;
 * is refused for another reason; or, put back, meets a block both changed, at once or once let go.
 */
type Plan =
  | "ok"
  | "lost"
  | "network"
  | "500"
  | "hold"
  | "conflict-first"
  | "held-writer"
  | "refused"
  | "merge-conflict"
  | "merge-conflict-held";

const networkError = () =>
  new ApiError(0, { error: { code: "network", message: "Not reached.", request_id: null } });

/** One page on a fake server: its revisions, its head, and each key's stored answer. */
let server: {
  revisions: Map<string, PageDoc>;
  head: string;
  n: number;
  writer: string | null;
  /** Until when the writer holds the place, as the page reads it. */
  writerUntil: string | null;
  /** What each suggestion meets: taken, or refused because no one writes any more. */
  suggestPlans: ("ok" | "no-writer")[];
  suggestions: { content: string | undefined; base: string }[];
  replies: Map<string, PageDetail>;
  plans: Plan[];
  holds: (() => void)[];
  saves: {
    content: string | undefined;
    base: string;
    key: string | undefined;
    keepalive: boolean;
    merge: boolean;
  }[];
  restores: { revision: string; base: string }[];
  conflicts: number;
};

const detailOf = (): PageDetail =>
  ({
    id: at.page_id,
    project_id: at.project_id,
    case_id: at.case_id,
    kind: "determination",
    title: "Risk determination",
    outline_id: null,
    head_revision_id: server.head,
    head_number: server.n,
    writer_actor_id: server.writer,
    writer_until: server.writerUntil,
    ready_to_freeze_at: null,
    document_id: null,
    frozen_version_id: null,
    frozen_version_number: null,
    frozen_revision_id: null,
    archived_at: null,
    created_at: "2026-10-15T09:00:00.000Z",
    updated_at: "2026-10-15T10:00:00.000Z",
    created_by_actor_id: ME,
    head: {
      id: server.head,
      page_id: at.page_id,
      number: server.n,
      base_revision_id: null,
      restored_from_revision_id: null,
      restored_from_number: null,
      text_hash: "a".repeat(64),
      previous_hash: null,
      hash: "c".repeat(64),
      draft_id: null,
      frozen_version_number: null,
      channel: "web",
      created_at: "2026-10-15T10:00:00.000Z",
      created_by_actor_id: ME,
      content: server.revisions.get(server.head),
      spans: [],
      changes: [],
    },
    suggestions: [],
  }) as unknown as PageDetail;

const conflict = () =>
  new ApiError(409, {
    error: { code: "conflict", message: "The page changed.", request_id: "req-c" },
  });

/** A put-back refused because both changed one block. */
const mergeConflict = () =>
  new ApiError(422, {
    error: { code: "refused", message: "Both changed a block.", request_id: "req-m" },
    refusal: { code: "page-merge-conflict", message: "Both changed a block." },
  } as never);

/**
 * A new head on `base` with `content`, or the conflict a stale base meets; a merge lands on the
 * head whatever its base.
 */
function commit(
  base: string,
  content: PageDoc,
  key: string | undefined,
  merge = false,
): PageDetail {
  const replayed = key ? server.replies.get(key) : undefined;
  if (replayed) return replayed;
  if (base !== server.head && !merge) {
    server.conflicts += 1;
    throw conflict();
  }
  server.n += 1;
  server.head = `r${server.n}`;
  server.revisions.set(server.head, content);
  const answer = detailOf();
  if (key) server.replies.set(key, answer);
  return answer;
}

/** Someone else saves the page. */
const otherSaves = (text: string) => {
  server.n += 1;
  server.head = `r${server.n}`;
  server.revisions.set(server.head, doc(text));
};

function fakeServer(
  name: string,
  input: Record<string, unknown>,
  options?: Record<string, unknown>,
) {
  if (name === "get-page") return Promise.resolve(detailOf());
  if (name === "take-page-writer") {
    server.writer = ME;
    return Promise.resolve(detailOf());
  }
  if (name === "restore-page-revision") {
    const base = input.base_revision_id as string;
    server.restores.push({ revision: input.revision_id as string, base });
    const was = server.revisions.get(input.revision_id as string) ?? doc("");
    try {
      return Promise.resolve(commit(base, was, undefined));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (name === "suggest-page-edit") {
    server.suggestions.push({
      content: textOf(input.content as PageDoc),
      base: input.base_revision_id as string,
    });
    if (server.suggestPlans.shift() === "no-writer")
      return Promise.reject(
        new ApiError(422, {
          error: { code: "refused", message: "Nobody is editing.", request_id: "req-n" },
          refusal: { code: "page-no-writer", message: "Nobody is editing." },
        } as never),
      );
    return Promise.resolve(detailOf());
  }
  if (name !== "save-page-revision") return Promise.resolve({});
  const content = input.content as PageDoc;
  const base = input.base_revision_id as string;
  const key = options?.idempotencyKey as string | undefined;
  server.saves.push({
    content: textOf(content),
    base,
    key,
    keepalive: options?.keepalive === true,
    merge: input.merge === true,
  });
  if (options?.keepalive) return Promise.resolve(detailOf());
  if (!onlineManager.isOnline()) return Promise.reject(networkError());
  const plan = server.plans.shift() ?? "ok";
  const land = () => commit(base, content, key, input.merge === true);
  switch (plan) {
    case "network":
      return Promise.reject(networkError());
    case "lost":
      land();
      return Promise.reject(networkError());
    case "500":
      return Promise.reject(
        new ApiError(500, {
          error: {
            code: "internal",
            message: "Sentinel the server failed.",
            request_id: "req-save",
          },
        }),
      );
    case "held-writer":
      return Promise.reject(
        new ApiError(422, {
          error: { code: "refused", message: "Someone else is writing.", request_id: "req-h" },
          refusal: { code: "page-writer-held", message: "Someone else is writing." },
        } as never),
      );
    case "refused":
      return Promise.reject(
        new ApiError(422, {
          error: { code: "refused", message: "This page is frozen.", request_id: "req-f" },
          refusal: { code: "page-frozen", message: "This page is frozen." },
        } as never),
      );
    case "conflict-first":
      otherSaves("Theirs");
      break;
    case "merge-conflict":
      return Promise.reject(mergeConflict());
    case "merge-conflict-held":
      return new Promise((_resolve, reject) => server.holds.push(() => reject(mergeConflict())));
    case "hold":
      return new Promise((resolve, reject) =>
        server.holds.push(() => {
          try {
            resolve(land());
          } catch (error) {
            reject(error);
          }
        }),
      );
  }
  try {
    return Promise.resolve(land());
  } catch (error) {
    return Promise.reject(error);
  }
}

let client: QueryClient;
/** The editor, its text as a field. */
const editor = {
  current: {
    text: doc("One"),
    doc() {
      return this.text;
    },
    setDoc(next: PageDoc) {
      this.text = next;
    },
    flag: () => {},
    cursorBlock: () => null,
    mentionBlocks: () => [],
    linkMention: () => false,
  } as PageEditorHandle & { text: PageDoc },
};

/** The page's own address, which the toast after close offers to open. */
const openPage = vi.fn();

function useHarness() {
  const page = useQuery({
    queryKey: keys.page(at.case_id, at.page_id),
    queryFn: () => apiFetch("get-page", at),
    staleTime: Number.POSITIVE_INFINITY,
  }).data as PageDetail;
  return usePageWriting(at, page, ME, editor, openPage);
}

const wrap = (children: ReactNode) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const mounted: (() => void)[] = [];
const open = () => {
  const hook = renderHook(useHarness, undefined, wrap);
  mounted.push(hook.unmount);
  return hook;
};
type Writer = ReturnType<typeof open>["result"];

/** The reader types `text`, as the editor reports it. */
const type = (result: Writer, text: string) =>
  act(() => {
    editor.current.text = doc(text);
    result.current.changed(doc(text));
  });
const pause = () => act(async () => vi.advanceTimersByTimeAsync(SAVE_AFTER_MS));
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
const reconnect = () =>
  act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  server = {
    revisions: new Map([["r1", doc("One")]]),
    head: "r1",
    n: 1,
    writer: ME,
    writerUntil: null,
    suggestPlans: [],
    suggestions: [],
    replies: new Map(),
    plans: [],
    holds: [],
    saves: [],
    restores: [],
    conflicts: 0,
  };
  editor.current.text = doc("One");
  vi.mocked(apiFetch).mockReset();
  vi.mocked(apiFetch).mockImplementation(fakeServer as never);
  vi.mocked(say).mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(keys.page(at.case_id, at.page_id), detailOf());
});
afterEach(async () => {
  for (const unmount of mounted.splice(0)) unmount();
  onlineManager.setOnline(true);
  // Lets every page's slot answer and leave, so no test's text waits into the next.
  for (const hold of server.holds.splice(0)) hold();
  await vi.advanceTimersByTimeAsync(120_000);
  clearKeptAfterClose();
  vi.useRealTimers();
});

const sent = () => server.saves.filter((s) => !s.keepalive);

describe("writing a page (E-1, E-20)", () => {
  it("saves once after the pause", async () => {
    const { result } = open();
    type(result, "Two");
    expect(sent()).toEqual([]);
    await pause();
    expect(sent().map((s) => s.content)).toEqual(["Two"]);
    expect(result.current.writing.state).toBe("saved");
  });

  it("saves an edit still inside its pause when the page unmounts", async () => {
    const { result, unmount } = open();
    type(result, "Typed and left");
    unmount();
    await settle();
    expect(sent().map((s) => s.content)).toEqual(["Typed and left"]);
    expect(textOf(server.revisions.get(server.head))).toBe("Typed and left");
  });

  it("a take of the writer's place answered after the page closed leaves nothing in the outbox", async () => {
    server.writer = null;
    client.setQueryData(keys.page(at.case_id, at.page_id), detailOf());
    let answerTake = () => {};
    vi.mocked(apiFetch).mockImplementation(((name: string, input: never, options: never) =>
      name === "take-page-writer"
        ? new Promise((resolve) => {
            answerTake = () => {
              server.writer = ME;
              resolve(detailOf());
            };
          })
        : fakeServer(name, input, options)) as never);
    const { result, unmount } = open();
    type(result, "Typed and left");
    unmount();
    await settle();
    expect(sent().map((s) => s.content)).toEqual(["Typed and left"]);
    expect(vi.mocked(apiFetch).mock.calls.some(([name]) => name === "take-page-writer")).toBe(true);
    expect(slotIfAny(`page:${at.page_id}`)).toBeUndefined();
    await act(async () => answerTake());
    await settle();
    expect(slotIfAny(`page:${at.page_id}`)).toBeUndefined();
  });

  it("sends no second save for a blur while a save is on its way", async () => {
    server.plans.push("hold");
    const { result } = open();
    type(result, "Two");
    await pause();
    expect(sent()).toHaveLength(1);
    let blurred: Promise<unknown> | undefined;
    act(() => {
      blurred = result.current.save();
    });
    await settle();
    expect(sent()).toHaveLength(1);
    await act(async () => {
      server.holds.shift()?.();
      await blurred;
    });
    expect(sent()).toHaveLength(1);
    expect(server.conflicts).toBe(0);
    expect(result.current.writing.state).toBe("saved");
  });

  it("sends a save whose answer was lost again under its key, and its replay moves the base", async () => {
    server.plans.push("lost");
    const { result } = open();
    type(result, "Two");
    await pause();
    await reconnect();
    expect(sent()).toHaveLength(2);
    expect(sent()[1]?.key).toBe(sent()[0]?.key);
    expect(sent()[1]?.base).toBe("r1");
    type(result, "Three");
    await pause();
    expect(sent()[2]?.base).toBe("r2");
    expect(server.conflicts).toBe(0);
    expect(textOf(server.revisions.get(server.head))).toBe("Three");
    expect(result.current.writing.state).toBe("saved");
  });

  it("a lost answer, then more typing: the first body goes again under its key, then the newer on the new head, with no conflict", async () => {
    server.plans.push("lost");
    const { result } = open();
    type(result, "Two");
    await pause();
    type(result, "Two and three");
    await pause();
    await reconnect();
    await settle();
    expect(sent().map((s) => [s.content, s.base])).toEqual([
      ["Two", "r1"],
      ["Two", "r1"],
      ["Two and three", "r2"],
    ]);
    expect(sent()[1]?.key).toBe(sent()[0]?.key);
    expect(sent()[2]?.key).not.toBe(sent()[0]?.key);
    expect(server.conflicts).toBe(0);
    expect(result.current.writing.state).toBe("saved");
  });

  it("an edit made offline, the page closed and opened again: the editor opens with it, and it is sent once the connection is back", async () => {
    act(() => onlineManager.setOnline(false));
    const first = open();
    type(first.result, "Typed on a train");
    first.unmount();
    await settle();
    editor.current.text = doc("One");
    const again = open();
    expect(textOf(again.result.current.opening)).toBe("Typed on a train");
    expect(again.result.current.writing.state).toBe("waiting");
    await act(async () => {
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sent().map((s) => s.content)).toEqual(["Typed on a train"]);
    expect(textOf(server.revisions.get(server.head))).toBe("Typed on a train");
  });

  it("says a server failure while online and tries again on its own", async () => {
    server.plans.push("500");
    const { result } = open();
    type(result, "Two");
    await pause();
    const failed = result.current.writing;
    expect(failed.state).toBe("failed");
    expect(failed.state === "failed" && (failed.error as ApiError).requestId).toBe("req-save");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(sent().map((s) => s.content)).toEqual(["Two", "Two"]);
    expect(result.current.writing.state).toBe("saved");
  });

  it("a server failure holds no newer text back: the newer text goes under its own key on the same base, the failed text never again (R3)", async () => {
    server.plans.push("500");
    const { result } = open();
    type(result, "Two");
    await pause();
    const failed = result.current.writing;
    expect(failed.state === "failed" && (failed.error as ApiError).requestId).toBe("req-save");
    type(result, "Two and three");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(sent()).toHaveLength(1);
    await pause();
    expect(sent().map((s) => s.content)).toEqual(["Two", "Two and three"]);
    expect(sent()[1]?.key).not.toBe(sent()[0]?.key);
    expect(sent()[1]?.base).toBe("r1");
    expect(result.current.writing.state).toBe("saved");
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(sent()).toHaveLength(2);
  });

  it("offline, the edit waits, and is sent once the connection is back", async () => {
    act(() => onlineManager.setOnline(false));
    const { result } = open();
    type(result, "Two");
    await pause();
    expect(result.current.writing.state).toBe("waiting");
    await act(async () => {
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sent().filter((s) => s.content === "Two").length).toBeGreaterThan(0);
    expect(textOf(server.revisions.get(server.head))).toBe("Two");
    expect(result.current.writing.state).toBe("saved");
  });

  it("a newer head turns the save back: the newer text shows and the reader's is kept with its base", async () => {
    server.plans.push("conflict-first");
    const { result } = open();
    type(result, "Mine");
    await pause();
    await settle();
    const replaced = result.current.writing;
    expect(replaced.state).toBe("replaced");
    expect(replaced.state === "replaced" && textOf(replaced.mine)).toBe("Mine");
    // The revision the turned-back save was written on, which Put my change back merges from.
    expect(replaced.state === "replaced" && replaced.base).toBe("r1");
    expect(textOf(editor.current.text)).toBe("Theirs");
  });

  it("a held writer's place makes the edit a suggestion", async () => {
    server.plans.push("held-writer");
    const { result } = open();
    type(result, "Mine");
    await pause();
    await settle();
    expect(result.current.writing.state).toBe("suggesting");
  });

  it("Restore waits for a save on its way, and goes on the head that save answered", async () => {
    server.plans.push("hold");
    const { result } = open();
    type(result, "Two");
    await pause();
    let restoring: Promise<unknown> | undefined;
    act(() => {
      restoring = result.current.restore("r1");
    });
    await settle();
    await act(async () => {
      server.holds.shift()?.();
      await restoring;
    });
    expect(server.restores).toEqual([{ revision: "r1", base: "r2" }]);
    expect(server.conflicts).toBe(0);
    expect(textOf(editor.current.text)).toBe("One");
  });

  it("save() during a resend of a lost save, newer text waiting, answers only once the newer text lands, with its head", async () => {
    server.plans.push("lost");
    const { result } = open();
    type(result, "Two");
    await pause();
    type(result, "Two and three");
    let saved: Promise<PageDetail["head"] | null> | undefined;
    act(() => {
      saved = result.current.save();
    });
    let head: PageDetail["head"] | null | undefined;
    await act(async () => {
      head = await saved;
    });
    expect(textOf(head?.content)).toBe("Two and three");
    expect(server.conflicts).toBe(0);
  });

  it("as the tab closes, a save in doubt goes again under its key before the newer text", async () => {
    server.plans.push("network");
    const { result } = open();
    type(result, "Two");
    await pause();
    type(result, "Two and three");
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    const away = server.saves.filter((s) => s.keepalive);
    expect(away.map((s) => [s.content, s.base])).toEqual([
      ["Two", "r1"],
      ["Two and three", "r1"],
    ]);
    expect(away[0]?.key).toBe(sent()[0]?.key);
  });
});

describe("a save turned back after the page closed (quality web-11b, Q3)", () => {
  /** The reader types, closes the page inside the pause, and the save that closing sends is turned back. */
  const closedOnConflict = async () => {
    server.plans.push("conflict-first");
    const first = open();
    type(first.result, "Mine");
    first.unmount();
    await settle();
  };

  it("a page opened again while its late save is still out shows the notice when that save is turned back", async () => {
    server.plans.push("hold");
    const first = open();
    type(first.result, "Mine");
    first.unmount();
    await settle();
    const again = open();
    expect(again.result.current.writing.state).toBe("waiting");
    otherSaves("Theirs");
    await act(async () => server.holds.shift()?.());
    await settle();
    const replaced = again.result.current.writing;
    expect(replaced.state).toBe("replaced");
    expect(replaced.state === "replaced" && textOf(replaced.mine)).toBe("Mine");
    expect(replaced.state === "replaced" && replaced.base).toBe("r1");
    expect(textOf(editor.current.text)).toBe("Theirs");
  });

  it("a late save refused for any other reason keeps nothing", async () => {
    server.plans.push("refused");
    const first = open();
    type(first.result, "Mine");
    first.unmount();
    await settle();
    expect(vi.mocked(say).mock.calls).toEqual([["This page is frozen."]]);
    const again = open();
    expect(again.result.current.writing.state).toBe("saved");
  });

  /** Someone else holds the writer's place, for ten minutes more. */
  const otherWrites = () => {
    server.writer = OTHER;
    server.writerUntil = new Date(Date.now() + 600_000).toISOString();
  };
  /** The reader types, closes the page, and the save that closing sends meets another writer. */
  const closedOnHeldWriter = async () => {
    server.plans.push("held-writer");
    const first = open();
    type(first.result, "Mine");
    otherWrites();
    first.unmount();
    await settle();
  };

  it("a late save refused because someone else writes opens again as the suggestion", async () => {
    openPage.mockClear();
    await closedOnHeldWriter();
    const [sentence, options] = vi.mocked(say).mock.calls.at(-1) ?? [];
    expect(sentence).toBe(
      "Someone else is writing Risk determination. Open it to send your change as a suggestion.",
    );
    (options as { action: { label: string; run: () => void } }).action.run();
    expect(openPage).toHaveBeenCalledOnce();
    const again = open();
    expect(again.result.current.writing.state).toBe("suggesting");
    expect(textOf(again.result.current.opening)).toBe("Mine");
    // The page's editor opens with `opening` (page-view.tsx); this one is set by hand.
    editor.current.text = again.result.current.opening as PageDoc;
    await act(async () => again.result.current.suggest());
    expect(server.suggestions).toEqual([{ content: "Mine", base: "r1" }]);
    expect(again.result.current.writing.state).toBe("suggested");
  });

  it("opened again after the writer's place lapsed, the kept change is Put my change back on its revision", async () => {
    await closedOnHeldWriter();
    server.writer = null;
    server.writerUntil = null;
    client.setQueryData(keys.page(at.case_id, at.page_id), detailOf());
    const again = open();
    const was = again.result.current.writing;
    expect(was).toMatchObject({ state: "replaced", held: true, base: "r1" });
    expect(was.state === "replaced" && textOf(was.mine)).toBe("Mine");
    await settle();
    act(() => again.result.current.putBack());
    await settle();
    expect(sent().at(-1)).toMatchObject({ content: "Mine", base: "r1", merge: true });
  });

  it("a put-back refused because someone writes again keeps the change in the editor as a suggestion on its revision", async () => {
    await closedOnHeldWriter();
    server.writer = null;
    server.writerUntil = null;
    client.setQueryData(keys.page(at.case_id, at.page_id), detailOf());
    const again = open();
    // The page's editor opens on the head beside the notice (page-view.tsx); set by hand here.
    editor.current.text = doc("One");
    await settle();
    server.plans.push("held-writer");
    otherWrites();
    act(() => again.result.current.putBack());
    await settle();
    expect(again.result.current.writing.state).toBe("suggesting");
    expect(textOf(editor.current.text)).toBe("Mine");
    await act(async () => again.result.current.suggest());
    expect(server.suggestions).toEqual([{ content: "Mine", base: "r1" }]);
  });

  it("a suggestion refused because no one writes any more becomes Put my change back, nothing dropped", async () => {
    await closedOnHeldWriter();
    client.setQueryData(keys.page(at.case_id, at.page_id), detailOf());
    server.suggestPlans.push("no-writer");
    const again = open();
    editor.current.text = again.result.current.opening as PageDoc;
    await act(async () => again.result.current.suggest());
    const was = again.result.current.writing;
    expect(was).toMatchObject({ state: "replaced", held: true, base: "r1" });
    expect(was.state === "replaced" && textOf(was.mine)).toBe("Mine");
  });

  it("a save turned back after the page closed is kept: the page opened again in this tab shows the notice with the reader's change", async () => {
    await closedOnConflict();
    const again = open();
    const replaced = again.result.current.writing;
    expect(replaced.state).toBe("replaced");
    expect(replaced.state === "replaced" && textOf(replaced.mine)).toBe("Mine");
    expect(replaced.state === "replaced" && replaced.base).toBe("r1");
    expect(again.result.current.opening).toBeNull();
    await settle();
    const cached = client.getQueryData<PageDetail>(keys.page(at.case_id, at.page_id));
    expect(cached?.head?.id).toBe("r2");
    expect(textOf(cached?.head?.content)).toBe("Theirs");
  });

  it("Put my change back on the page opened again sends the kept change with merge on the revision it was written on", async () => {
    await closedOnConflict();
    const again = open();
    await settle();
    act(() => again.result.current.putBack());
    await settle();
    expect(sent().at(-1)).toMatchObject({ content: "Mine", base: "r1", merge: true });
    expect(textOf(server.revisions.get(server.head))).toBe("Mine");
    expect(again.result.current.writing.state).toBe("saved");
  });

  it("the toast after close names the page and offers to open it", async () => {
    openPage.mockClear();
    await closedOnConflict();
    expect(vi.mocked(say).mock.calls).toEqual([
      [
        "Someone saved Risk determination before your change. Open it to put your change back.",
        { action: { label: "Open page", run: expect.any(Function) } },
      ],
    ]);
    vi.mocked(say).mock.calls[0]?.[1]?.action?.run();
    expect(openPage).toHaveBeenCalledOnce();
  });

  it("a page gone by the time its newer head is read keeps nothing to open", async () => {
    vi.mocked(apiFetch).mockImplementation(((name: string, input: never, options: never) =>
      name === "get-page"
        ? Promise.reject(
            new ApiError(404, {
              error: { code: "not_found", message: "No such page.", request_id: "req-g" },
            } as never),
          )
        : fakeServer(name, input, options)) as never);
    await closedOnConflict();
    expect(vi.mocked(say)).toHaveBeenCalledTimes(1);
    const again = open();
    expect(again.result.current.writing.state).toBe("saved");
  });

  it("the kept change is taken once: a third opening is plain", async () => {
    await closedOnConflict();
    const again = open();
    expect(again.result.current.writing.state).toBe("replaced");
    again.unmount();
    await settle();
    const third = open();
    expect(third.result.current.writing.state).toBe("saved");
  });

  it("a put-back refused for a clash after the page closed is kept as the reader's own change, not the copy with the head's blocks", async () => {
    server.plans.push("conflict-first", "merge-conflict");
    const first = open();
    type(first.result, "Mine");
    await pause();
    await settle();
    act(() => first.result.current.putBack());
    await settle();
    expect(first.result.current.clash).not.toBeNull();
    // Put back the rest, the clashing block as the head has it, refused once the page has closed.
    server.plans.push("merge-conflict-held");
    act(() => first.result.current.putBackRest(["b1"]));
    await settle();
    expect(sent().at(-1)).toMatchObject({ content: "Theirs", merge: true });
    first.unmount();
    await act(async () => server.holds.shift()?.());
    await settle();
    const again = open();
    const replaced = again.result.current.writing;
    expect(replaced.state).toBe("replaced");
    expect(replaced.state === "replaced" && textOf(replaced.mine)).toBe("Mine");
    expect(replaced.state === "replaced" && replaced.base).toBe("r1");
  });
});
