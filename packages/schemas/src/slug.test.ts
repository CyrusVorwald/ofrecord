import { describe, expect, it } from "vitest";
import { slugOf } from "./slug.ts";

describe("a name as a slug", () => {
  it.each([
    ["Café Ops", "cafe-ops"],
    ["Owner's desk", "owner-s-desk"],
    ["2026 budget", "project-2026-budget"],
    ["!!! ???", "project"],
    [`${"a".repeat(99)} b`, "a".repeat(99)],
    ["b".repeat(200), "b".repeat(100)],
  ])("%s is %s", (name, slug) => {
    expect(slugOf(name)).toBe(slug);
  });

  it("opens with the prefix it is given", () => {
    expect(slugOf("2026 insurance", "requirement")).toBe("requirement-2026-insurance");
    expect(slugOf("保険", "requirement")).toBe("requirement");
  });
});
