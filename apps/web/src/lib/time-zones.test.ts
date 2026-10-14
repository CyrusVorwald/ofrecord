import { describe, expect, it } from "vitest";
import { COMMON_ZONES, zoneGroups, zoneLabel, zoneMatches } from "./time-zones";

const summer = new Date("2026-07-01T12:00:00Z");

describe("time zones as a person picks one", () => {
  it("names a zone by its friendly name, its city, and its offset then", () => {
    expect(zoneLabel("America/New_York", summer)).toBe("Eastern Time (New York), UTC−4");
    expect(zoneLabel("Asia/Kolkata", summer)).toMatch(/\(Kolkata\), UTC\+5:30$/);
    expect(zoneLabel("UTC", summer)).toMatch(/^Coordinated Universal Time, UTC/);
  });

  it("suggests the browser's zone, the current one, then the common ones, each once", () => {
    const [suggested, all] = zoneGroups("Asia/Tokyo", "Europe/Paris", summer);
    expect(suggested?.items.map((o) => o.value)).toEqual([
      "Europe/Paris",
      "Asia/Tokyo",
      ...COMMON_ZONES,
    ]);
    expect(all?.items.some((o) => suggested?.items.some((s) => s.value === o.value))).toBe(false);
  });

  it("finds a zone by any word of its name, its city, or its id", () => {
    const [suggested] = zoneGroups(null, "America/New_York", summer);
    const ny = suggested?.items[0];
    if (!ny) throw new Error("No suggestion.");
    for (const query of ["eastern", "new york", "America/New_York", "utc-4", "york eastern"])
      expect(zoneMatches(ny, query)).toBe(true);
    expect(zoneMatches(ny, "tokyo")).toBe(false);
  });
});
