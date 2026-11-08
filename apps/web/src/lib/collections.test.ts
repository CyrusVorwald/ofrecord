import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CASE_ID as caseId, json, PROJECT_ID as projectId } from "../testing/fixtures";
import { segment } from "../testing/meetings";
import { everyPage } from "./collections";
import { keys } from "./keys";
import { cases, history, projectList } from "./tables";

const page = <T>(items: T[], next_cursor: string | null = null) => ({ items, next_cursor });

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient();
});
afterEach(() => {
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
      created_at: "2026-09-27T10:00:00.000Z",
      updated_at: "2026-09-27T10:00:00.000Z",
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

  it("reads every page of a list that is no table's into one, by its cursor (schemas A-2)", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("cursor=")
        ? json(200, page([segment(2)]))
        : json(200, page([segment(1)], "next")),
    );
    vi.stubGlobal("fetch", fetch);
    const at = { project_id: projectId, meeting_id: caseId, limit: 200 };
    const all = await everyPage("list-transcript-segments", at, new AbortController().signal);
    expect(all.items.map((l) => l.sequence)).toEqual([1, 2]);
    expect(all.next_cursor).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[0]).toContain("cursor=next");
  });
});
