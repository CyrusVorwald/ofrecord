import { describe, expect, it } from "vitest";
import { isoDate } from "./inputs.ts";

describe("a date", () => {
  it("is a day the calendar has", () => {
    expect(isoDate.safeParse("2028-02-29").success).toBe(true);
    expect(isoDate.safeParse("2026-02-30").error?.issues[0]?.message).toBe("must be a date");
  });
});
