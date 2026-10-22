import { describe, expect, it } from "vitest";
import { restoredAt } from "./reminders";

describe("a reminder put back by Undo (review S8)", () => {
  const now = Date.parse("2026-10-22T09:00:00.000Z");
  it("keeps a time still to come", () => {
    expect(restoredAt("2026-10-23T09:00:00.000Z", now)).toBe("2026-10-23T09:00:00.000Z");
  });
  it("brings a time already past to now, so the reminder still comes", () => {
    expect(restoredAt("2026-10-22T08:59:00.000Z", now)).toBe("2026-10-22T09:00:05.000Z");
  });
});
