import { describe, expect, it } from "vitest";
import { isEmailAddress, isPhoneNumber, valueFlaw } from "./value-flaws.ts";

describe("isEmailAddress", () => {
  it.each(["ada@example.org", "a.b+c@sub.example.co.uk", " ada@example.org "])(
    "reads %s as one",
    (t) => expect(isEmailAddress(t)).toBe(true),
  );
  it.each([
    "not-an-email",
    "ada@",
    "@example.org",
    "ada@example",
    "ada@@example.org",
    "a b@example.org",
    "ada..b@example.org",
  ])("refuses %s", (t) => expect(isEmailAddress(t)).toBe(false));
  it("refuses an address longer than 320 characters", () =>
    expect(isEmailAddress(`${"a".repeat(310)}@example.org`)).toBe(false));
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
  ])("reads %s as one", (t) => expect(isPhoneNumber(t)).toBe(true));
  it.each(["call me", "555-01", "1234567890123456", "202+555", "202 555 0143 then 2", ""])(
    "refuses %s",
    (t) => expect(isPhoneNumber(t)).toBe(false),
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
