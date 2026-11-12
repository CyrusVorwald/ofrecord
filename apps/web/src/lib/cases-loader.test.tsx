import type { QueryFilter } from "@ofrecord/schemas/query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "@/routes/_app.projects.$projectSlug.cases.index";
import { json } from "../testing/fixtures";
import { renderHook } from "../testing/render-hook";
import { caseListExtras } from "../testing/stories";
import { builtInViews, type CasesSearch, validateCasesSearch } from "./case-list";
import { viewPreferences } from "./display";
import { useFilterMemory } from "./filter-memory";
import { viewList } from "./views";
import { scopes } from "./writes";

// The case list's loader brings a View's remembered filter back before the list is read, so the
// unfiltered list never shows first (docs/client/lists.md, Filter memory; quality web-10, A-6).

const project = { id: "0190a000-0000-7000-8000-0000000000aa", slug: "purchasing" };
const big: QueryFilter = { field: "attribute:a1", op: "more_than", value: 10 };
const bigger: QueryFilter = { field: "attribute:a1", op: "more_than", value: 100 };
const remembered = (filter: QueryFilter): QueryFilter => ({
  and: [{ field: "state", op: "any_of", value: ["active"] }, filter],
});
const preference = (key: string, filter: QueryFilter | null) => ({
  view_key: key,
  display: {},
  filter,
  insight: null,
  updated_at: "2026-10-01T00:00:00.000Z",
});

let queryClient: QueryClient;
let fetch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(viewList(project.id).queryKey, {
    items: [],
    next_cursor: null,
  } as never);
  queryClient.setQueryData(viewPreferences(project.id).queryKey, {
    items: [
      preference("builtin:active", remembered(big)),
      preference("builtin:overdue", { and: [] }),
    ],
  } as never);
  // Every read answers an empty page, so a loader that reads the list goes on to return.
  const empty = { items: [], next_cursor: null, total: 0, group_totals: null, ...caseListExtras };
  fetch = vi.fn(() => Promise.resolve(json(200, empty)));
  vi.stubGlobal("fetch", fetch);
});
let rendered: (() => void) | undefined;
afterEach(() => {
  rendered?.();
  rendered = undefined;
  queryClient.clear();
  vi.unstubAllGlobals();
});

/**
 * The case list's page showing `search` on its View, as far as the memory sees it: mounted until
 * the returned function, or the test's end, unmounts it (the page left).
 */
function showPage(search: CasesSearch) {
  const view = builtInViews.find((v) => v.id === search.view);
  if (!view) throw new Error(`No built-in View ${search.view}.`);
  const { unmount } = renderHook(
    (shown: CasesSearch) => useFilterMemory(project.id, view, shown),
    search,
    (children) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
  rendered = unmount;
  return () => {
    unmount();
    rendered = undefined;
  };
}

/** Runs the loader for an address, answering the redirect it throws, or none. */
async function load(search: CasesSearch, cause: "enter" | "stay" | "preload") {
  const loader = Route.options.loader as (context: unknown) => Promise<unknown>;
  try {
    await loader({
      context: { queryClient, project },
      deps: validateCasesSearch({ ...search }),
      cause,
      params: { projectSlug: project.slug },
    });
    return null;
  } catch (thrown) {
    if (isRedirect(thrown)) return thrown.options.search as CasesSearch;
    throw thrown;
  }
}
const listReads = () =>
  (fetch.mock.calls as [string][]).filter(([url]) => /\/projects\/[^/]+\/cases\b/.test(url));
const filterOf = (search: CasesSearch | null) => search?.filter;
/** Whether each list read asked for `big`, the remembered filter's own condition. */
const readsBig = () => listReads().map(([url]) => decodeURIComponent(url).includes("attribute:a1"));

describe("the case list's loader and the remembered filter", () => {
  it("arriving at a View's plain address with a remembered filter reads the list once, filtered", async () => {
    const restored = await load({ view: "active", final_state: "active" }, "enter");
    expect(restored).toMatchObject({ view: "active", final_state: "active" });
    expect(filterOf(restored)).toEqual(big);
    expect(listReads()).toEqual([]);
  });

  it("switching to another View of the page restores its filter, and a filter cleared on the same View stays cleared", async () => {
    await load({ view: "overdue", overdue: true, final_state: "active" }, "enter");
    // Another View's tab, the palette, or a favorite: the page stays, the View is new.
    expect(filterOf(await load({ view: "active", final_state: "active" }, "stay"))).toEqual(big);
    // Its filter cleared on the same View: nothing comes back.
    await load({ view: "active", final_state: "active", filter: big }, "stay");
    expect(await load({ view: "active", final_state: "active" }, "stay")).toBeNull();
    // Leaving for a case and coming back to the same View restores its filter.
    expect(filterOf(await load({ view: "active", final_state: "active" }, "enter"))).toEqual(big);
  });

  it("a filter remembered and still being sent is the one restored", async () => {
    const sending = queryClient.getMutationCache().build(queryClient, {
      scope: { id: scopes.viewPreference(project.id, "builtin:active") },
      mutationFn: () => new Promise(() => {}),
    });
    void sending.execute({
      input: { project_id: project.id, view_key: "builtin:active", filter: remembered(bigger) },
      key: "k1",
    });
    expect(filterOf(await load({ view: "active", final_state: "active" }, "enter"))).toEqual(
      bigger,
    );
  });

  it("hovering a View's tab from another View preloads the list its arrival shows, filtered", async () => {
    showPage({ view: "overdue", overdue: true, final_state: "active" });
    expect(await load({ view: "active", final_state: "active" }, "preload")).toBeNull();
    expect(readsBig()).toEqual([true]);
  });

  it("hovering the View shown preloads the list a click there shows", async () => {
    // A click on the View shown, its filter changed on the page, is a stay: its own list shows.
    showPage({ view: "active", final_state: "active", filter: big });
    expect(await load({ view: "active", final_state: "active" }, "preload")).toBeNull();
    expect(readsBig()).toEqual([false]);
  });

  it("hovering from another page preloads the restored list", async () => {
    await load({ view: "active", final_state: "active" }, "enter");
    // The page shown on Active, then left for a case: a favorite or the sidebar enters it again.
    showPage({ view: "active", final_state: "active", filter: big })();
    fetch.mockClear();
    expect(await load({ view: "active", final_state: "active" }, "preload")).toBeNull();
    expect(readsBig()).toEqual([true]);
  });

  it("hovering a favorite from another page preloads its View's restored list", async () => {
    // A favorite links to its View alone (`favorite-views.tsx`); its click enters the View's own
    // list and restores (quality web-16 review S1).
    showPage({ view: "active", final_state: "active" })();
    expect(await load({ view: "active" }, "preload")).toBeNull();
    expect(readsBig()).toEqual([true]);
    expect(decodeURIComponent((listReads()[0] as [string])[0])).toContain("final_state=active");
  });

  it("a favorite pressed on the list opens its View's own list, its filter restored", async () => {
    // On the page another View shows: the click is a stay, to a link naming the View alone.
    await load({ view: "overdue", overdue: true, final_state: "active" }, "enter");
    const opened = await load({ view: "active" }, "stay");
    expect(opened).toMatchObject({ view: "active", final_state: "active" });
    // The View's own list, still arriving, then brings its remembered filter back.
    expect(filterOf(await load(opened ?? {}, "stay"))).toEqual(big);
  });
});
