import type { QueryFilter } from "@ofrecord/schemas/query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import type { CasesSearch, View } from "./case-list";
import { viewPreferences } from "./display";
import { rememberStep, restoreStep, useFilterMemory } from "./filter-memory";

const active: View = { id: "active", name: "Active", search: { final_state: "active" } };
const big: QueryFilter = { field: "attribute:a1", op: "more_than", value: 10 };
const mine: QueryFilter = {
  and: [{ field: "state", op: "any_of", value: ["active"] }, big],
};

describe("a reader's last filter of a list", () => {
  it("comes back when they arrive at the View's plain address", () => {
    expect(restoreStep({ view: "active", final_state: "active" }, active, mine)).toEqual({
      view: "active",
      final_state: "active",
      filter: big,
    });
    expect(restoreStep({ view: "active", final_state: "active" }, active, null)).toBeNull();
  });

  it("is the filter they choose, and the View's own forgets it", () => {
    expect(
      rememberStep({ view: "active", final_state: "active", filter: big }, active, null),
    ).toEqual(mine);
    expect(rememberStep({ view: "active", final_state: "active" }, active, mine)).toBeNull();
    // The same filter in another key order, as the database returns it, is not remembered again.
    const stored = {
      and: [{ op: "any_of", field: "state", value: ["active"] }, big],
    } as unknown as QueryFilter;
    expect(
      rememberStep({ view: "active", final_state: "active", filter: big }, active, stored),
    ).toBeUndefined();
    expect(rememberStep({ view: "active", final_state: "active" }, active, null)).toBeUndefined();
  });

  it("leaves a link that names a search or an instant as it is", () => {
    for (const named of [{ q: "acme" }, { as_of: "2026-10-01T00:00:00.000Z" }])
      expect(
        restoreStep({ view: "active", final_state: "active", ...named }, active, mine),
      ).toBeNull();
    expect(restoreStep({ view: "active", final_state: "rejected" }, active, mine)).toBeNull();
  });

  it("remembers that every filter was cleared from a View, and brings that back", () => {
    expect(rememberStep({ view: "active" }, active, null)).toEqual({ and: [] });
    expect(restoreStep({ view: "active", final_state: "active" }, active, { and: [] })).toEqual({
      view: "active",
    });
  });
});

describe("the case list's memory as the filter shown changes", () => {
  const project = "0190a000-0000-7000-8000-0000000000aa";
  afterEach(() => vi.unstubAllGlobals());

  /** The list shown at each search in turn on the Active View, and the filters it remembered. */
  async function shown(...searches: CasesSearch[]) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(viewPreferences(project).queryKey, {
      items: [
        {
          view_key: "builtin:active",
          display: {},
          filter: mine,
          insight: null,
          updated_at: "2026-10-01T00:00:00.000Z",
        },
      ],
    } as never);
    const fetch = vi.fn(() => Promise.resolve(json(200, { view_key: "builtin:active" })));
    vi.stubGlobal("fetch", fetch);
    const [first, ...rest] = searches;
    const { rerender, unmount } = renderHook(
      (search: CasesSearch) => useFilterMemory(project, active, search),
      first as CasesSearch,
      (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    );
    for (const search of rest) rerender(search);
    const sent = () =>
      (fetch.mock.calls as unknown as [string, RequestInit][])
        .filter(([url, init]) => url.includes("view-preferences") && init?.body !== undefined)
        .map(
          ([, init]) => (JSON.parse(String(init.body)) as { filter: QueryFilter | null }).filter,
        );
    await vi.waitFor(() => expect(sent().length).toBeGreaterThan(0));
    unmount();
    queryClient.clear();
    return sent();
  }

  it("forgets a filter cleared from the empty list or the hidden rows' notice, which show the View's own", async () => {
    expect(
      await shown(
        { view: "active", final_state: "active", filter: big },
        { view: "active", final_state: "active" },
      ),
    ).toEqual([null]);
  });

  it("remembers a filter Back shows again on the same View", async () => {
    expect(
      await shown(
        { view: "active", final_state: "active" },
        { view: "active", final_state: "rejected" },
      ),
    ).toEqual([{ field: "state", op: "any_of", value: ["rejected"] }]);
  });
});
