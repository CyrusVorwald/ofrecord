import { describe, expect, it } from "vitest";
import { sharesViews } from "./view-permissions.ts";

describe("sharesViews", () => {
  it("holds for write access or managing definitions alone, and for neither not", () => {
    expect(sharesViews(new Set(["project.write"]))).toBe(true);
    expect(sharesViews(new Set(["project.definitions.manage"]))).toBe(true);
    expect(sharesViews(new Set(["project.read", "project.export"]))).toBe(false);
    expect(sharesViews(new Set())).toBe(false);
  });
});
