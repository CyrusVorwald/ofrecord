import type { PermissionName } from "@ofrecord/schemas/lists";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASE_ID as caseId, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import {
  COMPOSER,
  composerFocusWanted,
  focusComposer,
  useMayComment,
  useMentionable,
} from "./comments";
import { type Session, sessionOptions } from "./session";
import { projectList } from "./tables";

const open = "0190a000-0000-7000-8000-0000000000aa";
const archived = "0190a000-0000-7000-8000-0000000000ab";
const reader = "0190a000-0000-7000-8000-0000000000ee";
const other = "0190a000-0000-7000-8000-0000000000ef";

const session = (projects: Record<string, PermissionName[]>): Session => ({
  actor: { id: reader, kind: "member", display_name: "Ada Approver" },
  organization: { id: "o", name: "Example", short_name: null, slug: "example", time_zone: null },
  member: null,
  home: { kind: "inbox", project_slug: null, view_id: null, from: "default" },
  channel: "web",
  permissions: { organization: [], projects },
});

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
const mounted: (() => void)[] = [];

/** Runs `hook` with the reader's session and the projects, one of them archived, already read. */
function run<T>(hook: () => T, held: Record<string, PermissionName[]>) {
  queryClient.setQueryData(sessionOptions.queryKey, session(held));
  queryClient.setQueryData(projectList.queryKey, {
    items: [
      { id: open, archived_at: null },
      { id: archived, archived_at: "2026-09-27T10:00:00.000Z" },
    ],
    next_cursor: null,
  } as never);
  const { result, unmount } = renderHook(hook, undefined, (children) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  ));
  mounted.push(unmount);
  return result;
}

beforeEach(() => {
  // What a test seeds stays as seeded; only the readers are read.
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  fetch = vi.fn(async () =>
    json(200, {
      items: [
        { actor_id: reader, display_name: "Ada Approver" },
        { actor_id: other, display_name: "Sam Lee" },
      ],
      next_cursor: null,
    }),
  );
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  queryClient.clear();
  document.body.replaceChildren();
});

describe("who may comment", () => {
  it("is whoever may write in the project, while it is open", () => {
    const writer: Record<string, PermissionName[]> = {
      [open]: ["project.read", "project.write"],
      [archived]: ["project.write"],
    };
    expect(run(() => useMayComment(open), writer).current).toBe(true);
    expect(run(() => useMayComment(archived), writer).current).toBe(false);
    expect(run(() => useMayComment(open), { [open]: ["project.read"] }).current).toBe(false);
  });
});

describe("whom a comment may mention", () => {
  it("reads the case's readers only once a field asks, and leaves the reader out", async () => {
    const result = run(() => useMentionable({ case_id: caseId }, open), {});
    expect(fetch).not.toHaveBeenCalled();
    act(() => result.current.want());
    await vi.waitFor(() =>
      expect(result.current.people?.map((p) => p.display_name)).toEqual(["Sam Lee"]),
    );
    expect(String(fetch.mock.calls[0]?.[0])).toContain(`/cases/${caseId}/readers`);
  });

  it("reads no one for a record's comments", async () => {
    const result = run(() => useMentionable({ record_id: "r1" }, open), {});
    act(() => result.current.want());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetch).not.toHaveBeenCalled();
    expect(result.current.people).toBeUndefined();
  });
});

describe("focus on the new comment's field", () => {
  it("goes there at once when it is shown, else waits for it, and is asked once", () => {
    const field = document.createElement("div");
    field.id = COMPOSER;
    field.tabIndex = -1;
    field.checkVisibility = () => true;
    document.body.append(field);
    focusComposer();
    expect(document.activeElement).toBe(field);
    expect(composerFocusWanted()).toBe(false);

    field.remove();
    focusComposer();
    expect(composerFocusWanted()).toBe(true);
    expect(composerFocusWanted()).toBe(false);
  });
});
