import { describe, expect, it } from "vitest";
import { parseShift, processClock, watchClock } from "./clock.ts";

const HOUR = 3_600_000;

describe("the server's clock", () => {
  it("records by the database's time, not this host's, when the host runs 6 hours ahead (X-N2)", async () => {
    const clock = processClock();
    const lines: string[] = [];
    // The database is 6 hours behind this host's wall clock: the host's clock is the wrong one.
    const watch = watchClock(clock, async () => new Date(Date.now() - 6 * HOUR), {
      log: (line) => lines.push(line),
    });
    await watch.ready;
    watch.stop();
    expect(Math.abs(clock.now().getTime() - (Date.now() - 6 * HOUR))).toBeLessThan(1_000);
    expect(watch.state().offsetMs).toBeGreaterThan(6 * HOUR - 1_000);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ event: "clock.drift" });
  });

  it("carries the database's time forward on the monotonic clock, so a wall clock step does not move it", async () => {
    const clock = processClock();
    clock.anchor(Date.UTC(2026, 9, 14, 12), performance.now());
    const first = clock.now().getTime();
    await new Promise((done) => setTimeout(done, 20));
    const second = clock.now().getTime();
    expect(second - first).toBeGreaterThanOrEqual(15);
    expect(second - first).toBeLessThan(1_000);
    expect(new Date(first).toISOString()).toMatch(/^2026-10-14T12:00:00/);
  });

  it("says nothing while the clocks agree, and keeps its last anchor when the database cannot be read", async () => {
    const clock = processClock();
    const lines: string[] = [];
    let fail = false;
    const watch = watchClock(
      clock,
      async () => {
        if (fail) throw new Error("connection refused");
        return new Date();
      },
      { log: (line) => lines.push(line), everyMs: 10 },
    );
    await watch.ready;
    expect(lines).toEqual([]);
    fail = true;
    await new Promise((done) => setTimeout(done, 40));
    watch.stop();
    expect(lines.some((l) => l.includes("clock.unread"))).toBe(true);
    expect(Math.abs(clock.now().getTime() - Date.now())).toBeLessThan(1_000);
  });

  it("shifts by the dev profile's amount, read in plain units", () => {
    expect([
      parseShift("6h"),
      parseShift("-2d"),
      parseShift("+90m"),
      parseShift("30s"),
      parseShift("0"),
    ]).toEqual([6 * HOUR, -48 * HOUR, 90 * 60_000, 30_000, 0]);
    expect(() => parseShift("next week")).toThrow(/not a clock shift/);
    const clock = processClock(parseShift("10d"));
    expect(clock.now().getTime() - Date.now()).toBeGreaterThan(10 * 24 * HOUR - 1_000);
  });
});
