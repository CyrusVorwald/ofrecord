import { describe, expect, it } from "vitest";
import {
  emailDomain,
  isPublicMailbox,
  isThrowawayAddress,
  organizationSlugFrom,
} from "./sign-up.ts";

describe("what sign-up judges of an address", () => {
  it("reads an address's domain, lowercased, and none where it has none", () => {
    expect(emailDomain("Ana@Ferncliff.ORG")).toBe("ferncliff.org");
    expect(emailDomain("ana@localhost")).toBeNull();
    expect(emailDomain("@ferncliff.org")).toBeNull();
    expect(emailDomain("not an address")).toBeNull();
  });

  it("knows a throwaway service, and its subdomains, and no other", () => {
    expect(isThrowawayAddress("x@mailinator.com")).toBe(true);
    expect(isThrowawayAddress("x@Inbox.YOPMAIL.com")).toBe(true);
    expect(isThrowawayAddress("x@ferncliff.org")).toBe(false);
    expect(isThrowawayAddress("x@notmailinator.com")).toBe(false);
    expect(isThrowawayAddress("nothing")).toBe(false);
  });

  it("knows a public mailbox service, where the limit per domain does not apply", () => {
    expect(isPublicMailbox("ana@gmail.com")).toBe(true);
    expect(isPublicMailbox("ana@Outlook.com")).toBe(true);
    expect(isPublicMailbox("ana@ferncliff.org")).toBe(false);
  });
});

describe("an organization's slug from its name", () => {
  it("is lowercase words joined by dashes", () => {
    expect(organizationSlugFrom("Ferncliff Trust")).toBe("ferncliff-trust");
    expect(organizationSlugFrom("  Kettle   Basin  County ")).toBe("kettle-basin-county");
    expect(organizationSlugFrom("Cedar & Pike")).toBe("cedar-and-pike");
    expect(organizationSlugFrom("Café Société")).toBe("cafe-societe");
  });

  it("opens with a letter and stays short", () => {
    expect(organizationSlugFrom("2026 Fund")).toBe("fund");
    expect(organizationSlugFrom("a".repeat(60))).toHaveLength(40);
    expect(organizationSlugFrom(`${"word ".repeat(7)}end`)).not.toMatch(/-$/);
  });

  it("is organization when the name gives nothing to open with", () => {
    expect(organizationSlugFrom("2026")).toBe("organization");
    expect(organizationSlugFrom("!!!")).toBe("organization");
  });
});
