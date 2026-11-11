import type { QueryFilter } from "@ofrecord/schemas/query";
import { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "@/routes/_app.projects.$projectSlug.cases.index";
import { json } from "../testing/fixtures";
import { caseListExtras } from "../testing/stories";
import { type CasesSearch, validateCasesSearch } from "./case-list";
import { viewPreferences } from "./display";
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
afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

/** Runs the loader for an address, answering the redirect it throws, or none. */
async function load(search: CasesSearch, cause: "enter" | "stay") {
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
});
