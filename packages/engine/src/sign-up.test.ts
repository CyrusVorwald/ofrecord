import { describe, expect, it } from "vitest";
import {
  emailDomain,
  isPublicMailbox,
  isThrowawayAddress,
  mailboxOf,
  organizationSlugFrom,
} from "./sign-up.ts";

describe("what sign-up judges of an address", () => {
  it("reads an address's domain, lowercased, and none where it has none", () => {
    expect(emailDomain("Ana@Ferncliff.ORG")).toBe("ferncliff.org");
    expect(emailDomain("ana@agency.gov.")).toBe("agency.gov");
    expect(emailDomain("ana@localhost")).toBeNull();
    expect(emailDomain("@ferncliff.org")).toBeNull();
    expect(emailDomain("not an address")).toBeNull();
  });

  it("knows a throwaway service, and its subdomains, and no other", () => {
    expect(isThrowawayAddress("x@mailinator.com")).toBe(true);
    expect(isThrowawayAddress("x@Inbox.YOPMAIL.com")).toBe(true);
    expect(isThrowawayAddress("x@ferncliff.org")).toBe(false);
    expect(isThrowawayAddress("x@mailinator.example")).toBe(false);
    expect(isThrowawayAddress("nothing")).toBe(false);
    // The vendored community list, not only a handful.
    expect(isThrowawayAddress("x@guerrillamailblock.com")).toBe(true);
    expect(isThrowawayAddress("x@0-mail.com")).toBe(true);
    // A deployment's own additions.
    expect(isThrowawayAddress("x@burner.example", [" Burner.example "])).toBe(true);
    expect(isThrowawayAddress("x@ok.example", ["burner.example"])).toBe(false);
  });

  it("reads the mailbox an address reaches, a +tag and Gmail's dots one inbox", () => {
    expect(mailboxOf("Ana+1@Ferncliff.org")).toBe("ana@ferncliff.org");
    expect(mailboxOf("a.n.a+x@googlemail.com")).toBe("ana@gmail.com");
    expect(mailboxOf("a.na@gmail.com")).toBe("ana@gmail.com");
    expect(mailboxOf("a.na@outlook.com")).toBe("a.na@outlook.com");
    expect(mailboxOf("nothing")).toBeNull();
  });

  it("knows a public mailbox service, where the limit per domain does not apply", () => {
    expect(isPublicMailbox("ana@gmail.com")).toBe(true);
    expect(isPublicMailbox("ana@Outlook.com")).toBe(true);
    expect(isPublicMailbox("ana@ferncliff.org")).toBe(false);
    // The vendored list (review B1): an ISP's, a country's, and a subdomain of one.
    for (const domain of [
      "googlemail.com",
      "ymail.com",
      "mac.com",
      "pm.me",
      "tutanota.com",
      "yahoo.co.uk",
      "hotmail.co.uk",
      "outlook.de",
      "gmx.de",
      "web.de",
      "qq.com",
      "163.com",
      "yandex.ru",
      "mail.ru",
      "comcast.net",
      "att.net",
    ])
      expect(isPublicMailbox(`ana@${domain}`), domain).toBe(true);
    expect(isPublicMailbox("ana@mail.Comcast.net")).toBe(true);
    expect(isPublicMailbox("ana@agency.gov")).toBe(false);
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
