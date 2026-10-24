import { describe, expect, it } from "vitest";
import { isReservedSlug, SignUpForm } from "./sign-up.ts";

describe("the sign-up form", () => {
  it("takes the two names, trimmed, and the time zone deadlines count in", () => {
    expect(
      SignUpForm.parse({
        organization_name: "  Ferncliff Trust ",
        display_name: "Ana Ruiz",
        time_zone: "America/Chicago",
      }),
    ).toEqual({
      organization_name: "Ferncliff Trust",
      display_name: "Ana Ruiz",
      time_zone: "America/Chicago",
    });
  });

  it("answers every problem at once, each at its field", () => {
    const parsed = SignUpForm.safeParse({
      organization_name: " ",
      display_name: "x".repeat(81),
      time_zone: "Mars/Olympus",
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
      ["organization_name", "Enter a name for the organization."],
      ["display_name", "A name for yourself is at most 80 characters."],
      ["time_zone", "Choose the time zone deadlines count in."],
    ]);
  });

  it("takes an address, lowercased, or none, and refuses a malformed or reserved one", () => {
    const parse = (organization_slug: string) =>
      SignUpForm.safeParse({
        organization_name: "Acme",
        display_name: "Ana",
        organization_slug,
        time_zone: "UTC",
      });
    expect(parse(" Acme-Co ").data?.organization_slug).toBe("acme-co");
    expect(parse("").success).toBe(true);
    expect(parse("2acme").error?.issues[0]?.message).toMatch(/^An address is 3 to 40/);
    expect(parse("ab").success).toBe(false);
    expect(parse("ofrecord-help").error?.issues[0]?.message).toBe(
      "That address is kept for OfRecord. Choose another.",
    );
  });

  it("refuses invisible format characters in a name", () => {
    const parsed = SignUpForm.safeParse({
      organization_name: "Acme\u202Eevil",
      display_name: "A\u200Bna",
      time_zone: "UTC",
    });
    expect(parsed.error?.issues.map((i) => i.path[0])).toEqual([
      "organization_name",
      "display_name",
    ]);
  });

  it("reserves OfRecord's name and the words of support and the app's paths", () => {
    for (const slug of ["ofrecord", "ofrecord-support", "admin", "support", "security", "api"])
      expect(isReservedSlug(slug)).toBe(true);
    expect(isReservedSlug("ferncliff-trust")).toBe(false);
  });
});
