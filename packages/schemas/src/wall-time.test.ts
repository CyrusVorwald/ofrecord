import { describe, expect, it } from "vitest";
import { localTime } from "./wall-time.ts";

const at = (day: string, hour: number, zone: string) =>
  localTime(new Date(`${day}T00:00:00Z`), hour, zone).toISOString();

// A wall time a clock change skips is the new offset's first instant, west and east of UTC alike;
// one it repeats is the first. (The plan holds a sweep of every zone over 2025 and 2026.)
describe("localTime", () => {
  it.each([
    ["America/Santiago", "2026-09-06", 0, "2026-09-06T04:00:00.000Z"],
    ["America/Havana", "2026-03-08", 0, "2026-03-08T05:00:00.000Z"],
    ["Africa/Cairo", "2026-04-24", 0, "2026-04-23T22:00:00.000Z"],
    ["Asia/Beirut", "2026-03-29", 0, "2026-03-28T22:00:00.000Z"],
    ["Europe/Berlin", "2026-03-29", 2, "2026-03-29T01:00:00.000Z"],
    ["America/New_York", "2026-03-08", 2, "2026-03-08T07:00:00.000Z"],
  ])("in %s on %s at %i is the first instant after the gap", (zone, day, hour, instant) => {
    expect(at(day, hour, zone)).toBe(instant);
  });

  it.each([
    ["America/Havana", "2026-11-01", 0, "2026-11-01T04:00:00.000Z"],
    ["Europe/Berlin", "2026-10-25", 2, "2026-10-25T00:00:00.000Z"],
  ])("in %s on %s at %i is the first of the two it repeats", (zone, day, hour, instant) => {
    expect(at(day, hour, zone)).toBe(instant);
  });
});
