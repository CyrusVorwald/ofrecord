import { describe, expect, it } from "vitest";
import { bySlugProjectFirst } from "./tables";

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
