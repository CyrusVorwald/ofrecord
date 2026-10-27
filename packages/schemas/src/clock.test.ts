import { describe, expect, it } from "vitest";
import { clockText } from "./clock.ts";

describe("a time of day as a reader reads it (review R2-N3)", () => {
  it("writes 24-hour and 12-hour times, midnight and noon included", () => {
    expect(clockText(14, 5)).toBe("14:05");
    expect(clockText(14, 5, "12h")).toBe("2:05 pm");
    expect(clockText(0, 30, "12h")).toBe("12:30 am");
    expect(clockText(12, 0, "12h")).toBe("12:00 pm");
  });
});
