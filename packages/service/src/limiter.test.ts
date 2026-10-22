import { describe, expect, it } from "vitest";
import { limitEngineReads, windowLimiter } from "./limiter.ts";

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

describe("limitEngineReads (review S6)", () => {
  it("lets a person try 30 drafts a minute, then asks them to wait, apart from their checks", () => {
    const ctx = { actor: { id: "limited-actor" }, now: new Date(Date.UTC(2026, 9, 22)) } as never;
    for (let i = 0; i < 30; i++) limitEngineReads(ctx, "try");
    expect(() => limitEngineReads(ctx, "try")).toThrow(
      "Drafts are being checked faster than OfRecord runs them. Try again in a minute.",
    );
    expect(() => limitEngineReads(ctx, "check")).not.toThrow();
  });
});
