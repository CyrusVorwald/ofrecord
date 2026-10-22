import { describe, expect, it } from "vitest";
import { SignUpForm } from "./sign-up.ts";

describe("the sign-up form", () => {
  it("takes the two names, trimmed", () => {
    expect(
      SignUpForm.parse({ organization_name: "  Ferncliff Trust ", display_name: "Ana Ruiz" }),
    ).toEqual({ organization_name: "Ferncliff Trust", display_name: "Ana Ruiz" });
  });

  it("answers every problem at once, each at its field", () => {
    const parsed = SignUpForm.safeParse({ organization_name: " ", display_name: "x".repeat(81) });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
      ["organization_name", "Enter a name for the organization."],
      ["display_name", "A name for yourself is at most 80 characters."],
    ]);
  });
});
