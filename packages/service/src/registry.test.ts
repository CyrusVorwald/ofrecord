import { describe, expect, it } from "vitest";
import { z } from "zod";
import { listOperations, registerOperation } from "./registry.ts";

describe("registry", () => {
  it("refuses duplicate operation names", () => {
    const op = {
      name: "whoami",
      group: "organization",
      tier: 1 as const,
      method: "GET" as const,
      path: "/whoami",
      input: z.object({}),
      output: z.object({}),
      permissions: [],
      phase: 1 as const,
      description: "The current Actor.",
    };
    registerOperation(op);
    expect(() => registerOperation(op)).toThrow(/already registered/);
    expect(listOperations()).toHaveLength(1);
  });
});
