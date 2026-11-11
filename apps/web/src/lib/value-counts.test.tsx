import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { type CasesSearch, type ListDisplay, listDefaults } from "./case-list";
import { useValueCounts } from "./value-counts";

// A Filter menu's counts (docs/client/lists.md, the filter bar): read over the list's filter alone,
// and given up once a changed filter makes them out of date (quality web-10, B-11).

const project = "0190a000-0000-7000-8000-0000000000aa";
const process = "0190a000-0000-7000-8000-0000000000bb";
const amount = "attribute:0190a000-0000-7000-8000-0000000000c1";

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // No count is answered, so each stays in flight until it is given up.
  fetch = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

const fields = [{ field: "state", values: ["active", "rejected"] }];
const counts = (search: CasesSearch, display: ListDisplay = listDefaults) =>
  renderHook(
    (s: CasesSearch) => useValueCounts(project, s, display, fields, true),
    search,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
const sent = () => fetch.mock.calls as [string, RequestInit | undefined][];

describe("useValueCounts", () => {
  it("cancels a count a changed filter has made out of date", async () => {
    const { rerender, unmount } = counts({ following: true });
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    rerender({ following: true, process_id: process });
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[0]?.[1]?.signal?.aborted).toBe(true);
    expect(sent()[1]?.[1]?.signal?.aborted).toBe(false);
    unmount();
  });

  it("asks over the list's filter alone, never its order, groups, columns, or page", async () => {
    const display: ListDisplay = {
      sort: "attribute",
      sort_attribute: amount,
      direction: "asc",
      group: "process",
      sub_group: "attribute",
      sub_group_attribute: amount,
      columns: ["process", amount],
      finished: "past_week",
    };
    const { unmount } = counts({ following: true, limit: 10, q: "harbor" }, display);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    const asked = new URL(sent()[0]?.[0] ?? "", "http://localhost").searchParams;
    expect([...new Set(asked.keys())].sort()).toEqual([
      "field",
      "filter",
      "following",
      "q",
      "values",
    ]);
    unmount();
  });
});
