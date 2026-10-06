import { describe, expect, it } from "vitest";
import { CONFLICT_CHANGES_LIMIT, errorDetails } from "./envelope.ts";

describe("a conflict's changes", () => {
  it("are at most the latest five", () => {
    const changes = (n: number) => Array.from({ length: n }, (_, i) => `Change ${i + 1}.`);
    expect(errorDetails.changes.safeParse(changes(CONFLICT_CHANGES_LIMIT)).success).toBe(true);
    expect(errorDetails.changes.safeParse(changes(CONFLICT_CHANGES_LIMIT + 1)).success).toBe(false);
  });
});
