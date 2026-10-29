import { describe, expect, it } from "vitest";
import { Drafted } from "./drafts.ts";

/** ADR 0017, section 8: the body a write held as a Draft answers with (quality tests T-1). */
describe("Drafted", () => {
  it("parses the Draft answer's body, its reasons a closed list", () => {
    const body = {
      draft: {
        id: "0192f0a0-0000-7000-8000-000000000001",
        operation: "create-share",
        confirmation: "Share Case 35 with Ferncliff Housing Alliance.",
        changes: ["Ferncliff Housing Alliance can read Case 35."],
        why: ["outside", "judge_escalated"],
        url: "https://reviews.example/drafts/0192f0a0-0000-7000-8000-000000000001",
        status: "open",
        reason: null,
      },
    };
    expect(Drafted.parse(body)).toEqual(body);
    expect(Drafted.safeParse({ draft: { ...body.draft, why: ["because"] } }).success).toBe(false);
  });
});
