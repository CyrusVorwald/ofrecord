import { describe, expect, it } from "vitest";
import type { Delegation } from "../state.ts";
import { delegationSentence, delegationStanding } from "./delegations.ts";

const actors = { sam: "Sam Lee", lee: "Lee Park" };

/**
 * A delegation named in days of the delegator's own time zone (wave 7, SA-6): planned at 21:00 in
 * New York on 23 October for leave from 24 October through 30 October, it starts and ends at New
 * York midnight, waits through that evening, and its sentence names those days, never UTC's.
 */
describe("a delegation named in a time zone", () => {
  const d: Delegation = {
    from: "sam",
    to: "lee",
    kinds: ["approval"],
    startsAt: new Date("2026-10-24T04:00:00Z"),
    endsAt: new Date("2026-10-31T04:00:00Z"),
    timeZone: "America/New_York",
  };
  const newYorkEvening = new Date("2026-10-24T01:00:00Z");

  it("waits through the evening before the day it starts", () => {
    expect(delegationStanding(d, newYorkEvening)).toBe("scheduled");
    expect(delegationStanding(d, new Date("2026-10-24T04:00:00Z"))).toBe("in_force");
  });

  it("names its days in its zone", () => {
    expect(delegationSentence(d, actors, newYorkEvening)).toBe(
      "Sam Lee delegated approvals to Lee Park from 24 October 2026 until 30 October 2026.",
    );
    // Read in UTC, its last instant falls on 31 October; in New York it is still 30 October.
    const { timeZone: _, ...inUtc } = d;
    expect(delegationSentence(inUtc, actors, newYorkEvening)).toBe(
      "Sam Lee delegated approvals to Lee Park from 24 October 2026 until 31 October 2026.",
    );
  });
});
