import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "./api";
import { pageList, revisionList } from "./pages";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

afterEach(() => vi.mocked(apiFetch).mockReset());

const at = { project_id: "p", case_id: "c" };

/** A list two pages long: the first page names a cursor, the second none. */
function twoPages() {
  vi.mocked(apiFetch).mockImplementation((async (_name: string, input: { cursor?: string }) =>
    input.cursor === "next"
      ? { items: [{ id: "second" }], next_cursor: null }
      : { items: [{ id: "first" }], next_cursor: "next" }) as never);
}

describe("a case's pages and a page's revisions (B-4)", () => {
  it("reads every page of a case's pages", async () => {
    twoPages();
    const read = await new QueryClient().fetchQuery(pageList(at));
    expect(read.items.map((p) => p.id)).toEqual(["first", "second"]);
  });

  it("reads a page's revisions past the first page", async () => {
    twoPages();
    const read = await new QueryClient().fetchInfiniteQuery({
      ...revisionList(at, "pg"),
      pages: 2,
    });
    expect(read.pages.flatMap((p) => p.items).map((r) => r.id)).toEqual(["first", "second"]);
  });
});
