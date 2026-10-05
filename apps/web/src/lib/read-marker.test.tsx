import type { CaseDetail } from "@ofrecord/schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseDetail, json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { firstNew, useMarkRead } from "./read-marker";

const me = "reader";
const comment = (id: string, author: string, created_at: string) => ({
  id,
  author_actor_id: author,
  created_at,
});

describe("firstNew", () => {
  const comments = [
    comment("a", "other", "2026-10-01T09:00:00.000Z"),
    comment("b", me, "2026-10-01T10:00:00.000Z"),
    comment("c", "other", "2026-10-01T11:00:00.000Z"),
  ];

  it("is the first comment by someone else after the marker", () => {
    expect(firstNew(comments, me, "2026-10-01T09:30:00.000Z")).toBe("c");
    expect(firstNew(comments, me, "2026-10-01T09:00:00.000Z")).toBe("c");
  });

  it("is none without a marker, or with nothing after it", () => {
    expect(firstNew(comments, me, null)).toBeUndefined();
    expect(firstNew(comments, me, undefined)).toBeUndefined();
    expect(firstNew(comments, me, "2026-10-01T11:00:00.000Z")).toBeUndefined();
  });

  it("passes over the reader's own comment still being sent", () => {
    const pending = {
      ...comment("d", "other", "2026-10-01T12:00:00.000Z"),
      pending: true as const,
    };
    expect(firstNew([pending], me, "2026-10-01T11:00:00.000Z")).toBeUndefined();
  });
});

describe("useMarkRead", () => {
  let queryClient: QueryClient;
  let fetch: ReturnType<typeof vi.fn>;
  const detail = caseDetail() as unknown as CaseDetail;
  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = new QueryClient();
    fetch = vi.fn(async () => json(200, { read_through: "2026-10-01T11:00:00.000Z" }));
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    queryClient.clear();
  });
  const marks = () =>
    (fetch.mock.calls as [string, RequestInit][])
      .filter(([url]) => url.endsWith("/read"))
      .map(([, init]) => JSON.parse(String(init.body)).read_through);

  const mounted = (props: { newest: string | undefined; readThrough: string | null | undefined }) =>
    renderHook(
      (p: typeof props) =>
        useMarkRead(detail.case.project_id, detail.case.id, p.newest, p.readThrough),
      props,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );

  it("marks the newest comment shown a second after it passes the marker, once", async () => {
    const view = mounted({ newest: "2026-10-01T11:00:00.000Z", readThrough: null });
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(marks()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(marks()).toEqual(["2026-10-01T11:00:00.000Z"]);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `/api/v1/projects/${detail.case.project_id}/cases/${detail.case.id}/read`,
    );
    // The marker read again is the same; nothing more is sent until a newer comment shows.
    view.rerender({ newest: "2026-10-01T11:00:00.000Z", readThrough: "2026-10-01T11:00:00.000Z" });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    view.rerender({ newest: "2026-10-01T12:00:00.000Z", readThrough: "2026-10-01T11:00:00.000Z" });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(marks()).toEqual(["2026-10-01T11:00:00.000Z", "2026-10-01T12:00:00.000Z"]);
    view.unmount();
  });

  it("sends nothing before the comments are read, or for a comment already read", async () => {
    const unread = mounted({ newest: "2026-10-01T11:00:00.000Z", readThrough: undefined });
    const read = mounted({
      newest: "2026-10-01T11:00:00.000Z",
      readThrough: "2026-10-01T11:00:00.000Z",
    });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(marks()).toEqual([]);
    unread.unmount();
    read.unmount();
  });

  it("sends nothing while the page is hidden", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const view = mounted({ newest: "2026-10-01T11:00:00.000Z", readThrough: null });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(marks()).toEqual([]);
    view.unmount();
  });
});
