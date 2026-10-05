import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json } from "../testing/fixtures";
import { keys } from "./keys";
import { cases, history, projectList } from "./tables";

const projectId = "0190a000-0000-7000-8000-0000000000aa";
const caseId = "0190a000-0000-7000-8000-000000000001";
const page = <T>(items: T[], next_cursor: string | null = null) => ({ items, next_cursor });

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient();
});
afterEach(() => {
  vi.unstubAllGlobals();
  queryClient.clear();
});

describe("a collection", () => {
  it("keys its reads from keys.ts", () => {
    const params = { project_id: projectId, sort: "updated" as const };
    expect(cases.listOptions(params).queryKey).toEqual(keys.list("cases", params, "all"));
    expect(cases.infiniteListOptions(params).queryKey).toEqual(keys.list("cases", params, "pages"));
  });

  it("nests a case's list under the case, so the case's invalidation reaches it", async () => {
    const params = { project_id: projectId, case_id: caseId };
    const key = history.infiniteListOptions(params).queryKey;
    expect(key.slice(0, 2)).toEqual([...keys.case(caseId)]);
    queryClient.setQueryData(key, { pages: [page([])], pageParams: [undefined] });
    await queryClient.invalidateQueries({ queryKey: keys.case(caseId) });
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("reads every page of a whole list into one", async () => {
    const row = (id: string, name: string) => ({
      id,
      name,
      slug: "s",
      archived_at: null,
      created_at: "",
      updated_at: "",
    });
    const fetch = vi.fn(async (url: string) =>
      url.includes("cursor=")
        ? json(200, page([row("0190a000-0000-7000-8000-000000000012", "Grants")]))
        : json(200, page([row("0190a000-0000-7000-8000-000000000011", "Purchasing")], "next")),
    );
    vi.stubGlobal("fetch", fetch);
    const all = await queryClient.fetchQuery(projectList);
    expect(all.items.map((p) => p.name)).toEqual(["Purchasing", "Grants"]);
    expect(all.next_cursor).toBeNull();
    expect(fetch.mock.calls[1]?.[0]).toBe(
      "/api/v1/projects?include_archived=true&limit=200&cursor=next",
    );
  });
});
