import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failure, json } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { caseRow } from "@/testing/stories";
import { useCaseActs } from "./case-acts";

// What a list's Follow and Unfollow say, and when (RL-2, the sweep's K-2): the toast at the press,
// before any answer; refusals said once answered; an Undo every row of which is refused says so
// and is not called undone.

const said = vi.hoisted(() => [] as { title: string; undo?: () => unknown }[]);
vi.mock("@/lib/toasts", () => ({
  say: (title: string, options: { undo?: () => unknown } = {}) => {
    said.push({ title, ...options });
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

const rows = [caseRow(12, {}), caseRow(13, {})].map((row) => ({
  ...row,
  summary: { ...row.summary, following: true },
}));

describe("a list's Unfollow (RL-2, K-2)", () => {
  it("says it at the press, before the server answers, and names a refusal once answered", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async (path) => {
      await held;
      return path.includes(rows[1]?.id ?? "")
        ? json(403, failure("not_permitted", "Sentinel you may not unfollow it."))
        : json(200, { case_id: rows[0]?.id, following: false });
    };
    const done = acts().follow(rows, false);
    await vi.waitFor(() => expect(said.map((s) => s.title)).toEqual(["Unfollowed 2 cases."]));
    release();
    await done;
    expect(said.map((s) => s.title)).toEqual([
      "Unfollowed 2 cases.",
      "1 could not be unfollowed: Case 13: Sentinel you may not unfollow it.",
    ]);
  });

  it("answers an Undo every row of which is refused as not done, so it is never called undone", async () => {
    answer = (path) =>
      path.endsWith("/follow")
        ? json(403, failure("not_permitted", "Sentinel you may not follow it."))
        : json(200, { case_id: "x", following: false });
    await acts().follow(rows, false);
    const undo = said[0]?.undo;
    expect(await undo?.()).toBe(false);
    expect(said.at(-1)?.title).toMatch(/^2 could not be undone: /);
  });
});
