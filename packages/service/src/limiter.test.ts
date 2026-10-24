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

  // Runtime audit R2-2: at 10,000 keys the oldest went first, which was the client being slowed.
  const t0 = Date.UTC(2026, 9, 24);
  const at = (ms: number) => new Date(t0 + ms);

  it("keeps a slowed key slowed while 100,000 other keys are counted in its window", () => {
    const limit = windowLimiter(10, 60_000);
    for (let i = 0; i < 10; i++) limit.count("victim", at(0));
    for (let i = 0; i < 100_000; i++) limit.count(`other-${i}`, at(1_000));
    expect(limit.slowed("victim", at(2_000))).toBe(true);
    expect(limit.slowed("victim", at(60_000))).toBe(false);
  });

  it("holds 100,000 live keys with their counts, and counts a new key rather than refusing it", () => {
    const limit = windowLimiter(10, 60_000);
    for (let i = 0; i < 100_000; i++) for (let n = 0; n < 9; n++) limit.count(`key-${i}`, at(0));
    limit.count("key-0", at(1_000));
    expect(limit.slowed("key-0", at(1_000))).toBe(true);
    expect(limit.slowed("stranger", at(1_000))).toBe(false);
    limit.count("stranger", at(1_000));
    expect(limit.slowed("stranger", at(1_000))).toBe(false);
  });

  it("counts a slowed key afresh once its own window ends, though a key slowed later still waits", () => {
    // A key slowed late in its window sat behind one slowed earlier in a later window: past its
    // end it was neither slowed nor counted, so it failed without limit.
    const limit = windowLimiter(3, 60_000);
    limit.count("a", at(0));
    limit.count("a", at(0));
    for (const t of [50_000, 50_000, 55_000]) limit.count("b", at(t));
    limit.count("a", at(59_000));
    let allowed = 0;
    for (let i = 0; i < 1000; i++) {
      const t = at(61_000 + i * 40);
      if (limit.slowed("a", t)) continue;
      allowed += 1;
      limit.count("a", t);
    }
    expect(allowed).toBe(3);
  });

  it("counts 200,000 keys past its cap in time that does not grow with each eviction", () => {
    const limit = windowLimiter(10, 60_000);
    for (let i = 0; i < 100_000; i++) limit.count(`full-${i}`, at(0));
    const started = performance.now();
    for (let i = 0; i < 200_000; i++) limit.count(`past-${i}`, at(1_000));
    // About 0.2 s here; deleting each oldest key from the front of a Map took 13 s for 100,000.
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(limit.size()).toBe(100_000);
  });

  it("drops expired keys by time, without their being looked up again", () => {
    const limit = windowLimiter(2, 60_000);
    for (let i = 0; i < 1_000; i++) limit.count(`key-${i}`, at(0));
    for (let i = 0; i < 1_000; i++) for (const _ of [1, 2]) limit.count(`slow-${i}`, at(0));
    expect(limit.size()).toBe(2_000);
    limit.count("later", at(60_000));
    expect(limit.size()).toBe(1);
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
