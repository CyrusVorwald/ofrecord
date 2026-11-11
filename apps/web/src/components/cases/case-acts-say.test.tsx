import type { CaseListItem } from "@ofrecord/schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOLLOWING_VIEW } from "@/lib/case-list";
import { viewShown } from "@/lib/shown-views";
import { failure, json } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { caseRow, storyCase } from "@/testing/stories";
import { useFollow } from "../case/follow-button";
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

describe("a list's Follow beside a case's own (runtime R1-10)", () => {
  it("sends a case's own Follow only once that case's bulk Undo has answered", async () => {
    const [one, two] = [caseRow(21, {}), caseRow(22, {})].map((row) => ({
      ...row,
      summary: { ...row.summary, following: false },
    })) as [CaseListItem, CaseListItem];
    const at = `/api/v1/projects/${one.project_id}/cases/${one.id}`;
    const sent: string[] = [];
    let release: () => void = () => {};
    const undoHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    answer = async (path) => {
      sent.push(path);
      if (path === `${at}/unfollow`) await undoHeld;
      return json(200, { case_id: "x", following: path.endsWith("/follow") });
    };
    acts().follow([one, two], true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    // Undo is pressed, and the first case's request held; the reader follows that case again from
    // its own page meanwhile.
    void said[0]?.undo?.();
    await vi.waitFor(() => expect(sent.filter((p) => p.endsWith("/unfollow"))).toHaveLength(2));
    const base = storyCase({ following: false });
    const detail = { ...base, case: { ...base.case, id: one.id, project_id: one.project_id } };
    const own = renderHook(
      () => useFollow(detail),
      undefined,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    ).result;
    act(() => own.current.toggle(false));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(sent.filter((p) => p === `${at}/follow`)).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(sent.filter((p) => p === `${at}/follow`)).toHaveLength(2));
    expect(sent.lastIndexOf(`${at}/follow`)).toBeGreaterThan(sent.indexOf(`${at}/unfollow`));
  });
});

describe("a list's Follow and Following (quality sweep K-9)", () => {
  it("reads again whether the Project's Following shows, once the follows are answered", async () => {
    const shown = viewShown(rows[0]?.project_id ?? "", FOLLOWING_VIEW);
    queryClient.setQueryData(shown.queryKey, { total: 0, items: [] });
    answer = () => json(200, { case_id: "x", following: true });
    acts().follow(rows.slice(0, 2), true);
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(shown.queryKey)?.isInvalidated).toBe(true),
    );
  });
});

describe("a list's Mark as read (quality sweep K-4)", () => {
  it("marks read through the newest comment the row was shown", async () => {
    const shown = "2026-09-26T08:00:00.000Z";
    const row = { ...caseRow(31, {}), unread_comments: 2, last_comment_at: shown };
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (new URL(url, "http://localhost").pathname.endsWith("/read"))
          sent.push(JSON.parse(String(init?.body)));
        return json(200, {
          read_through: shown,
          was_read_through: null,
          was_inbox_read_through: null,
        });
      }),
    );
    acts().markRead([row]);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ read_through: shown });
  });
});
