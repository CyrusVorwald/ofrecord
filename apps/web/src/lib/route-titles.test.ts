import { describe, expect, it } from "vitest";
import { loadingTitle, routeTitles } from "./route-titles";

describe("each route's name while it loads (SC-1)", () => {
  it("names every route, one thing by what it is, and the product only for none", () => {
    expect(Object.values(routeTitles).every((t) => t.length > 0)).toBe(true);
    expect(loadingTitle("/_app/work")).toBe("My work");
    expect(loadingTitle("/_app/projects/$projectSlug/cases/$caseId")).toBe("Case");
    expect(loadingTitle("/no/such/route")).toBe("OfRecord");
  });
});
