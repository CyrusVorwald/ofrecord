import { afterEach, describe, expect, it, vi } from "vitest";
import { logPoolUse, poolBudgetNote } from "./health.ts";

/**
 * Runtime R3-2: nothing said how many database sessions a process holds, the event listener's one
 * outside the pool included, nor how many it used.
 */
describe("the pool's budget in the logs", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the pool and the listener at start", () => {
    expect(poolBudgetNote(10)).toBe("database budget: pool 10 + listener 1");
  });

  it("writes one database.pool line each interval until stopped", () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const pool = { totalCount: 6, idleCount: 2, waitingCount: 1 };
    const stop = logPoolUse(pool, 10, (line) => lines.push(line), 1_000);
    vi.advanceTimersByTime(999);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      event: "database.pool",
      total: 6,
      idle: 2,
      waiting: 1,
      max: 10,
    });
    pool.waitingCount = 0;
    vi.advanceTimersByTime(1_000);
    expect(JSON.parse(lines[1] as string)).toMatchObject({ waiting: 0 });
    stop();
    vi.advanceTimersByTime(5_000);
    expect(lines).toHaveLength(2);
  });
});
