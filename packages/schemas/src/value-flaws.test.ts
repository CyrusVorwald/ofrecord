import { describe, expect, it } from "vitest";
import { addressOf, isEmailAddress, isPhoneNumber, valueFlaw } from "./value-flaws.ts";

describe("isEmailAddress", () => {
  it.each([
    "ada@example.org",
    "a.b+c@sub.example.co.uk",
    " ada@example.org ",
    "first&last@x.com",
    "a/b@x.org",
    "user@example.xn--p1ai",
    "user@münchen.de",
    "josé@example.es",
    "Jane Doe <jane@example.org>",
    "jose\u0301@example.es",
  ])("reads %s as one", (t) => expect(isEmailAddress(t)).toBe(true));
  it.each([
    "not-an-email",
    "ada@",
    "@example.org",
    "ada@example",
    "ada@@example.org",
    "a b@example.org",
    "ada..b@example.org",
    ".ada@example.org",
    "ada@example.123",
  ])("refuses %s", (t) => expect(isEmailAddress(t)).toBe(false));
  it("refuses an address longer than 320 characters", () =>
    expect(isEmailAddress(`${"a".repeat(310)}@example.org`)).toBe(false));
  it("reads a mail program's contact down to its address", () => {
    expect(addressOf("Jane Doe <jane@example.org> ")).toBe("jane@example.org");
    expect(addressOf(" ada@example.org ")).toBe("ada@example.org");
  });
});

describe("isPhoneNumber", () => {
  it.each([
    "+1 202 555 0143",
    "(202) 555-0143",
    "202.555.0143",
    "+44 20 7946 0958",
    "5550143",
    "202-555-0143 ext. 12",
    "202 555 0143 x12",
    "x1234",
    "ext. 204",
    "1-800-FLOWERS",
    "+49 (0)30 1234567",
    "0049/30/1234567",
    "202\u2013555\u20130100",
    "(202) 555-0100, ext. 5",
    "1-800-flowers",
  ])("reads %s as one", (t) => expect(isPhoneNumber(t)).toBe(true));
  it.each(["call me", "n/a", "12", "1234567890123456", "202+555", ""])("refuses %s", (t) =>
    expect(isPhoneNumber(t)).toBe(false),
  );
});

describe("valueFlaw", () => {
  it("names a list's flaw when any element has it", () => {
    expect(valueFlaw("email", ["ada@example.org", "not-an-email"])).toBe("Not an email address");
    expect(valueFlaw("phone", [{ e164: "+12025550143" }, "nope"])).toBe("Not a phone number");
  });
  it("is null for a sound value, nothing, and another type", () => {
    expect(valueFlaw("email", ["ada@example.org"])).toBeNull();
    expect(valueFlaw("phone", null)).toBeNull();
    expect(valueFlaw("text", "not-an-email")).toBeNull();
  });
});
