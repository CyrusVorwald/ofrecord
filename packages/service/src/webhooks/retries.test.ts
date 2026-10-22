import { describe, expect, it } from "vitest";
import { nextTryAt, RETRY_MINUTES } from "./deliveries.ts";

/** The retry schedule against Standard Webhooks (`spec/standard-webhooks.md`), as pure functions. */
describe("the retry schedule", () => {
  const now = new Date("2026-10-14T12:00:00Z");

  it("spreads each wait by up to a tenth either way", () => {
    const at = (r: number) =>
      (nextTryAt(1, { status: 500, headers: {} }, now, () => r)?.getTime() ?? 0) - now.getTime();
    const minute = (RETRY_MINUTES[0] as number) * 60_000;
    expect(at(0)).toBe(minute * 0.9);
    expect(at(1)).toBe(minute * 1.1);
    expect(nextTryAt(RETRY_MINUTES.length + 1, { status: 500, headers: {} }, now)).toBeNull();
  });

  it("waits as long as a 429 or 503 asks, in seconds or as a date, up to a day", () => {
    const waited = (retryAfter: string) =>
      (nextTryAt(
        1,
        { status: 429, headers: { "retry-after": retryAfter } },
        now,
        () => 0.5,
      )?.getTime() ?? 0) - now.getTime();
    expect(waited("7200")).toBe(7_200_000);
    expect(waited("Wed, 14 Oct 2026 13:00:00 GMT")).toBe(3_600_000);
    expect(waited("999999")).toBe(24 * 3_600_000);
    // A wait it cannot read leaves the schedule's own.
    expect(waited("soon")).toBe(60_000);
    const asked = nextTryAt(1, { status: 503, headers: { "retry-after": "600" } }, now, () => 0.5);
    expect(asked?.getTime()).toBe(now.getTime() + 600_000);
    // Only a 429 or 503 is read for it.
    const other = nextTryAt(1, { status: 500, headers: { "retry-after": "600" } }, now, () => 0.5);
    expect(other?.getTime()).toBe(now.getTime() + 60_000);
  });
});
