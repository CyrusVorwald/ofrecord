import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failure, json } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { caseRow } from "@/testing/stories";
import { useCaseActs } from "./case-acts";

// What a list's Follow and Unfollow say, and when (RL-2; review S3, S4; the sweep's K-2): the toast
// at the press, before any answer; once answered, only what was done; an Undo that some cases
// refuse says which and is not called undone.

type Said = { id: string; title: string; undo?: () => unknown; closed: boolean };
const said = vi.hoisted(() => [] as Said[]);
vi.mock("@/lib/toasts", () => ({
  say: (title: string, options: { undo?: () => unknown } = {}) => {
    const id = `toast-${said.length}`;
    said.push({ id, title, ...options, closed: false });
    return id;
  },
  unsay: (id: string) => {
    const toast = said.find((s) => s.id === id);
    if (toast) toast.closed = true;
  },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

let queryClient: QueryClient;
let answer: (path: string) => Response | Promise<Response>;
beforeEach(() => {
  said.length = 0;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => answer(new URL(url, "http://localhost").pathname)),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  queryClient.clear();
});

const acts = () =>
  renderHook(
    () => useCaseActs("purchasing"),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  ).result.current;

const rows = [caseRow(12, {}), caseRow(13, {}), caseRow(14, {})].map((row) => ({
  ...row,
  summary: { ...row.summary, following: true },
}));
const refuse = (what: string) =>
  json(403, failure("not_permitted", `Sentinel you may not ${what}.`));
const open = () => said.filter((s) => !s.closed).map((s) => s.title);

describe("a list's Unfollow (RL-2; review S3, S4; K-2)", () => {
  it("says it at the press, returns at once, and once answered says only what it did", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async (path) => {
      await held;
      return path.includes(rows[1]?.id ?? "")
        ? refuse("unfollow it")
        : json(200, { case_id: "x", following: false });
    };
    // Nothing waits on the answers, so the other acts stay usable meanwhile (S4).
    expect(acts().follow(rows, false)).toBeUndefined();
    expect(open()).toEqual(["Unfollowed 3 cases."]);
    release();
    await vi.waitFor(() =>
      expect(open()).toEqual([
        "Unfollowed 2 of 3 cases. 1 could not be unfollowed: Case 13: Sentinel you may not unfollow it.",
      ]),
    );
  });

  it("says only why, with no Undo, when every case is refused", async () => {
    answer = () => refuse("unfollow it");
    acts().follow(rows, false);
    await vi.waitFor(() => expect(said.at(-1)?.title).toMatch(/^3 could not be unfollowed: /));
    expect(open()).toEqual([said.at(-1)?.title]);
    expect(said.at(-1)?.undo).toBeUndefined();
  });

  it("answers an Undo every row of which is refused as not done, so it is never called undone", async () => {
    answer = (path) =>
      path.endsWith("/follow")
        ? refuse("follow it")
        : json(200, { case_id: "x", following: false });
    acts().follow(rows, false);
    const undo = said[0]?.undo;
    expect(await undo?.()).toBe(false);
    expect(said.at(-1)?.title).toMatch(/^3 could not be undone: /);
  });

  it("says an Undo that some cases refuse for the rest, never undone for all", async () => {
    answer = (path) =>
      path.endsWith("/follow") && path.includes(rows[2]?.id ?? "")
        ? refuse("follow it")
        : json(200, { case_id: "x", following: true });
    acts().follow(rows, false);
    expect(await said[0]?.undo?.()).toBe(false);
    expect(said.at(-1)?.title).toBe(
      "Undone for 2 of 3 cases. 1 could not be undone: Case 14: Sentinel you may not follow it.",
    );
  });
});
