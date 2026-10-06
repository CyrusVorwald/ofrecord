import { describe, expect, it } from "vitest";
import { asOfSearch, bySlugProjectFirst } from "./tables";

describe("the policy or form a slug names in a project", () => {
  it("is the project's own over the organization's, as a citation resolves it", () => {
    const organization = { slug: "travel", project_id: null };
    const own = { slug: "travel", project_id: "project" };
    const other = { slug: "procurement-policy", project_id: null };
    expect(bySlugProjectFirst([organization, own, other], "travel")).toBe(own);
    expect(bySlugProjectFirst([organization, other], "travel")).toBe(organization);
    expect(bySlugProjectFirst([organization, own], "missing")).toBeUndefined();
  });
});

describe("a record's as_of in the address", () => {
  it("keeps an instant the API reads and names every other as now, over the router's raw search", () => {
    for (const as_of of ["2026-10-06T03:31:14Z", "2026-10-06T03:31+02:00", "2024-02-29T00:00:00Z"])
      expect(asOfSearch({ as_of })).toEqual({ as_of });
    for (const as_of of [
      "garbage",
      "2026-10-06T03:31:14",
      "2026-02-30T00:00:00Z",
      "2026-13-01T00:00Z",
      5,
    ]) {
      const search = asOfSearch({ as_of });
      // The router lays the result over the raw search, so the key is named to replace it.
      expect(search).toHaveProperty("as_of", undefined);
      expect({ as_of, ...search }.as_of).toBeUndefined();
    }
  });
});
