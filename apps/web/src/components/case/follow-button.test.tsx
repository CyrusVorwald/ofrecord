import { toast } from "@ofrecord/ui/components/toast";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Action, heard } from "@/lib/actions";
import { FOLLOWING_VIEW } from "@/lib/case-list";
import { viewShown } from "@/lib/shown-views";
import { failure, json } from "@/testing/fixtures";
import { renderHook } from "@/testing/render-hook";
import { storyCase } from "@/testing/stories";
import { FOLLOW_KEY, useFollow } from "./follow-button";

describe("⇧S, follow the case", () => {
  it("is a single key, so the single-key switch silences it and the palette still offers it (KB-7)", () => {
    const action: Action = {
      id: "follow-case",
      label: "Unfollow case",
      key: FOLLOW_KEY,
      scope: "page",
      kind: "soft",
      run: () => {},
    };
    expect(heard([action], true)).toEqual([action]);
    expect(heard([action], false)).toEqual([]);
  });
});

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  queryClient.clear();
});

const REFUSED = "You may not follow this case.";
const OFFLINE = "The server could not be reached. Check your connection and try again.";
/** Every request is answered by `answer`. */
const answering = (answer: () => Promise<Response>) => {
  const fetch = vi.fn(answer);
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const refused = () => Promise.resolve(json(403, failure("not_permitted", REFUSED)));
const follow = (detail = storyCase({ following: false })) =>
  renderHook(
    () => useFollow(detail),
    undefined,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
const said = (added: { mock: { calls: unknown[][] } }, title: string) =>
  added.mock.calls.filter(([options]) => (options as { title?: string }).title === title).length;

describe("a refused or offline Follow", () => {
  it("a refused Follow shows the case as not followed and says the server's sentence", async () => {
    const added = vi.spyOn(toast, "add");
    answering(refused);
    const { result } = follow();
    act(() => result.current.toggle(false));
    expect(result.current.following).toBe(true);
    await vi.waitFor(() => expect(said(added, REFUSED)).toBe(1));
    expect(result.current.following).toBe(false);
  });

  it("an offline Follow shows the case as not followed and says why", async () => {
    const added = vi.spyOn(toast, "add");
    const fetch = answering(() => Promise.reject(new TypeError("Failed to fetch")));
    const { result } = follow();
    act(() => result.current.toggle(false));
    // Its one retry runs out first.
    await vi.waitFor(() => expect(said(added, OFFLINE)).toBe(1), { timeout: 4_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.following).toBe(false);
  });

  it("a Follow from the key that is refused closes its toast and says why", async () => {
    const added = vi.spyOn(toast, "add");
    const closed = vi.spyOn(toast, "close");
    answering(refused);
    const { result } = follow();
    act(() => result.current.toggle(true));
    const id = added.mock.results[0]?.value as string;
    expect(said(added, "Following Case 12")).toBe(1);
    await vi.waitFor(() => expect(said(added, REFUSED)).toBe(1));
    expect(closed).toHaveBeenCalledWith(id);
    expect(result.current.following).toBe(false);
  });

  it("a Follow from the key refused after the reader left the case says why once", async () => {
    const added = vi.spyOn(toast, "add");
    let refuse = () => {};
    const fetch = answering(
      () =>
        new Promise((resolve) => {
          refuse = () => void refused().then(resolve);
        }),
    );
    const rendered = follow();
    act(() => rendered.result.current.toggle(true));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    rendered.unmount();
    refuse();
    await vi.waitFor(() => expect(said(added, REFUSED)).toBe(1));
    // Nothing more comes: the sentence is said by one of the two, never both.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(said(added, REFUSED)).toBe(1);
  });
});

describe("the case page's Follow and Following (quality web-9b, 2)", () => {
  it("reads again whether the Project's Following shows, once a Follow is answered", async () => {
    const detail = storyCase({ following: false });
    const shown = viewShown(detail.case.project_id, FOLLOWING_VIEW);
    queryClient.setQueryData(shown.queryKey, { total: 0, items: [] });
    answering(() => Promise.resolve(json(200, { case_id: detail.case.id, following: true })));
    const { result } = follow(detail);
    act(() => result.current.toggle(false));
    await vi.waitFor(() =>
      expect(queryClient.getQueryState(shown.queryKey)?.isInvalidated).toBe(true),
    );
  });
});
