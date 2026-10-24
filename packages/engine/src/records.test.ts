import { describe, expect, it } from "vitest";
import {
  captureNeedsHolds,
  holdStanding,
  isGovernmentAddress,
  transcriptDisposalAt,
} from "./records.ts";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("when the disposal job may remove material (ADR 0018, section 8)", () => {
  it("removes an unadded transcript once the minutes are sent", () => {
    expect(
      transcriptDisposalAt({
        minutesSentAt: day("2026-05-02"),
        meetingAt: day("2026-05-01"),
        days: 30,
      }),
    ).toEqual(day("2026-05-02"));
  });

  it("removes it 30 days after the meeting when no minutes were sent", () => {
    expect(
      transcriptDisposalAt({ minutesSentAt: null, meetingAt: day("2026-05-01"), days: 30 }),
    ).toEqual(day("2026-05-31"));
    expect(
      transcriptDisposalAt({ minutesSentAt: null, meetingAt: day("2026-05-01"), days: 7 }),
    ).toEqual(day("2026-05-08"));
  });
});

describe("a hold's standing", () => {
  const now = day("2026-06-15");

  it("is in force until released", () => {
    expect(holdStanding({ releasedAt: null, now })).toEqual({
      state: "in_force",
      deletionResumesAt: null,
      protects: true,
    });
  });

  it("still protects for 30 days after release, as a delay after a release by mistake", () => {
    expect(holdStanding({ releasedAt: day("2026-06-01"), now })).toEqual({
      state: "released",
      deletionResumesAt: day("2026-07-01"),
      protects: true,
    });
    expect(holdStanding({ releasedAt: day("2026-05-01"), now }).protects).toBe(false);
    expect(holdStanding({ releasedAt: day("2026-05-16"), now }).protects).toBe(false);
  });

  it("protects no more once a records officer ends the 30 days early", () => {
    expect(
      holdStanding({ releasedAt: day("2026-06-01"), protectionEndedAt: day("2026-06-10"), now }),
    ).toEqual({ state: "released", deletionResumesAt: day("2026-06-10"), protects: false });
  });
});

describe("government customers", () => {
  it("knows a government address, .gov, .mil, fed.us, or a state's .us, whatever its case", () => {
    expect(isGovernmentAddress("rowan@agency.GOV")).toBe(true);
    expect(isGovernmentAddress("ops@army.mil")).toBe(true);
    expect(isGovernmentAddress("ops@state.ca.gov")).toBe(true);
    expect(isGovernmentAddress("ops@agency.gov.")).toBe(true);
    expect(isGovernmentAddress("ana@ferncliff.org")).toBe(false);
    expect(isGovernmentAddress("someone@gov.example.com")).toBe(false);
    // The federal fed.us and the .us locality domains of the states (owner, 22 October).
    expect(isGovernmentAddress("ranger@fs.fed.us")).toBe(true);
    expect(isGovernmentAddress("clerk@dot.state.tx.us")).toBe(true);
    expect(isGovernmentAddress("clerk@co.marin.ca.us.")).toBe(true);
    expect(isGovernmentAddress("ana@example.us")).toBe(false);
    expect(isGovernmentAddress("ana@fed.us")).toBe(false);
    expect(isGovernmentAddress("ana@shop.zz.us")).toBe(false);
    expect(isGovernmentAddress("not an address")).toBe(false);
  });

  it("keeps capture off for a government customer until legal holds work", () => {
    const base = { shape: "saas", governmentEntity: false, legalHolds: false };
    expect(captureNeedsHolds(base)).toBe(false);
    expect(captureNeedsHolds({ ...base, governmentEntity: true })).toBe(true);
    expect(captureNeedsHolds({ ...base, shape: "federal_civilian" })).toBe(true);
    expect(captureNeedsHolds({ ...base, shape: "dev" })).toBe(false);
    expect(captureNeedsHolds({ ...base, governmentEntity: true, legalHolds: true })).toBe(false);
    expect(captureNeedsHolds({ ...base, shape: "il5", legalHolds: true })).toBe(false);
  });
});
