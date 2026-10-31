import { describe, expect, it } from "vitest";
import { Finding } from "./verification.ts";

describe("a verification finding", () => {
  const finding = (code: string) => ({ code, level: "warning", message: "Rule 2 never applies." });

  it("carries one of the finding codes, and no other", () => {
    expect(Finding.safeParse(finding("rule-gap")).success).toBe(true);
    expect(Finding.safeParse(finding("quote-missing")).success).toBe(true);
    expect(Finding.safeParse(finding("rule-gaps")).success).toBe(false);
  });
});
