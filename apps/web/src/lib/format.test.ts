import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime } from "./format";

describe("what the client words itself", () => {
  it("writes a day and an instant in UTC, as the engine does", () => {
    expect(formatDate("2026-09-27T23:30:00.000Z")).toBe("27 September 2026");
    expect(formatDateTime("2026-05-03T14:05:59.000Z")).toBe("3 May 2026, 14:05 UTC");
    expect(formatDateTime("2026-05-03T04:07:00.000+02:00")).toBe("3 May 2026, 02:07 UTC");
  });
});
