import { describe, expect, it } from "vitest";
import { emailsIn, localInput, startsOf } from "./meeting-times";

describe("meeting times", () => {
  it("starts at the next half hour at least ten minutes off", () => {
    expect(startsOf(new Date("2026-10-16T14:05:00Z")).toISOString()).toBe(
      "2026-10-16T14:30:00.000Z",
    );
    expect(startsOf(new Date("2026-10-16T14:25:00Z")).toISOString()).toBe(
      "2026-10-16T15:00:00.000Z",
    );
    expect(startsOf(new Date("2026-10-16T14:20:00Z")).toISOString()).toBe(
      "2026-10-16T14:30:00.000Z",
    );
  });

  it("writes a local instant as a datetime-local input holds it", () => {
    expect(localInput(new Date(2026, 9, 6, 9, 5))).toBe("2026-10-06T09:05");
  });

  it("reads addresses from free text, each once", () => {
    expect(emailsIn("Ana@Ferncliff.org, bo@x.gov\nnot an address ana@ferncliff.org")).toEqual([
      "ana@ferncliff.org",
      "bo@x.gov",
    ]);
  });
});
