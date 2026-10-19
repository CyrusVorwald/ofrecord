import { describe, expect, it } from "vitest";
import { coverageNote } from "./query-sentences.ts";

describe("what a query's answer covers", () => {
  it("names the count, that visibility is judged now, and the instant when it is not now", () => {
    expect(coverageNote({ subject: "cases", counted: 1047, asOf: null })).toBe(
      "Counted over 1,047 cases you can read now.",
    );
    expect(
      coverageNote({ subject: "decisions", counted: 1, asOf: new Date("2026-10-01T17:00:00Z") }),
    ).toBe("Counted over 1 decision you can read now, as of 1 October 2026, 17:00:00 UTC.");
  });

  it("says when only the reader's own cases are counted", () => {
    expect(coverageNote({ subject: "decisions", counted: 3, asOf: null, own: true })).toBe(
      "Counted over 3 decisions you can read now. Only your own cases are counted.",
    );
  });
});
