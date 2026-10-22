import { describe, expect, it } from "vitest";
import { windowLimiter } from "./limiter.ts";

describe("windowLimiter", () => {
  it("slows a key past its allowance until its window is over, each key apart", () => {
    const limit = windowLimiter(2, 60_000);
    const at = (s: number) => new Date(Date.UTC(2026, 9, 22, 0, 0, s));
    limit.count("a", at(0));
    expect(limit.slowed("a", at(1))).toBe(false);
    limit.count("a", at(2));
    expect(limit.slowed("a", at(3))).toBe(true);
    expect(limit.slowed("b", at(3))).toBe(false);
    expect(limit.slowed("a", at(61))).toBe(false);
  });
});
