import { describe, expect, it } from "vitest";
import { hiddenCount } from "./hidden";

describe("hiddenCount", () => {
  it("is the unfiltered count less the filtered one, never below none, and none while either is unknown", () => {
    expect(hiddenCount(12, 6)).toBe(6);
    expect(hiddenCount(6, 6)).toBe(0);
    // A row joined the filtered list after the unfiltered count was read.
    expect(hiddenCount(5, 6)).toBe(0);
    expect(hiddenCount(undefined, 6)).toBe(0);
    expect(hiddenCount(12, undefined)).toBe(0);
  });
});
