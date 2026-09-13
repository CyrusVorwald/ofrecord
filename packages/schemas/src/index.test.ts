import { describe, expect, it } from "vitest";
import { ProcessDefinition } from "./index.ts";

describe("ProcessDefinition", () => {
  it("rejects a definition without an intake form", () => {
    const result = ProcessDefinition.safeParse({
      schemaVersion: 2,
      name: "x",
      requirements: [],
      milestones: [],
    });
    expect(result.success).toBe(false);
  });
});
