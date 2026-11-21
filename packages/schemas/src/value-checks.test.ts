import { describe, expect, it } from "vitest";
import type { FormField } from "./form.ts";
import {
  AttributeConfig,
  addressOf,
  checkElement,
  checkFormValues,
  configKeyTypes,
  formValuesSchema,
  isEmailAddress,
  isPhoneNumber,
  recordValueIssues,
  StoredAttributeConfig,
} from "./value-checks.ts";

const field = (f: Partial<FormField> & Pick<FormField, "slug" | "type">): FormField =>
  ({ label: f.slug, required: false, ...f }) as FormField;

const form = {
  fields: [
    field({ slug: "item", type: "text", required: true }),
    field({ slug: "amount", type: "currency", currency: "USD", required: true }),
    field({ slug: "due", type: "date" }),
  ],
};

describe("a form's values", () => {
  it("are checked as the server stores them: each field's problem at its path, in the form's order", () => {
    const { issues } = checkFormValues(
      form,
      { amount: { amount: "1,0", currency: "USD" }, due: "soon", other: 1 },
      "intake_values",
    );
    expect(issues.map((i) => i.path)).toEqual([
      ["intake_values", "item"],
      ["intake_values", "amount"],
      ["intake_values", "due"],
      ["intake_values", "other"],
    ]);
  });

  it("are a schema whose issues are the same, at the field's own path, and whose value is as stored", () => {
    const values = { amount: { amount: "1,0", currency: "USD" } };
    const parsed = formValuesSchema(form).safeParse(values);
    const checked = checkFormValues(form, values, "intake_values");
    expect(parsed.error?.issues.map((i) => [i.path, i.message])).toEqual(
      checked.issues.map((i) => [i.path.slice(1), i.message]),
    );
    const good = formValuesSchema(form).safeParse({
      item: "Laptop",
      amount: { amount: "01,250.5", currency: "USD" },
    });
    expect(good.data).toEqual({ item: "Laptop", amount: { amount: "1250.5", currency: "USD" } });
  });
});

describe("a record's values", () => {
  const attribute = (slug: string, more: Record<string, unknown> = {}) => ({
    slug,
    name: slug,
    type: "text",
    config: {},
    is_required: false,
    is_multi_value: false,
    archived_at: null,
    ...more,
  });

  it("name an attribute not named, archived, refused, or required and missing", () => {
    const issues = recordValueIssues(
      [
        attribute("name", { is_required: true }),
        attribute("old", { archived_at: "2026-01-01T00:00:00Z" }),
        attribute("count", { type: "number" }),
      ],
      { old: "x", count: "three", stray: 1 },
    );
    expect(issues.map((i) => i.path[1])).toEqual(["old", "count", "stray", "name"]);
  });

  it("leave a required attribute alone in a partial change", () => {
    expect(
      recordValueIssues([attribute("name", { is_required: true })], {}, { partial: true }),
    ).toEqual([]);
  });
});

describe("an email or phone value (records-lists 5.2)", () => {
  const email = { name: "Email", type: "email", config: {} };
  const phone = { name: "Phone", type: "phone", config: {} };

  it("is stored when it is an address or a number", () => {
    expect(checkElement(email, "ada@example.org")).toEqual({ ok: true, value: "ada@example.org" });
    expect(checkElement(phone, "+1 202 555 0143")).toEqual({ ok: true, value: "+1 202 555 0143" });
    expect(checkElement(phone, { e164: "+12025550143", raw: "202 555 0143", x: 1 })).toEqual({
      ok: true,
      value: { e164: "+12025550143", raw: "202 555 0143" },
    });
  });

  it("is refused in one sentence when it is not", () => {
    expect(checkElement(email, "not-an-email")).toEqual({
      ok: false,
      message: "Email must be an email address, such as name@example.org.",
    });
    expect(checkElement(phone, "call me")).toEqual({
      ok: false,
      message: "Phone must be a phone number, such as +1 202 555 0143.",
    });
    expect(checkElement(phone, { e164: "nope" }).ok).toBe(false);
  });

  it("is stored trimmed, and an address a mail program wrote as its address alone", () => {
    expect(checkElement(email, " Jane Doe <jane@example.org> ")).toEqual({
      ok: true,
      value: "jane@example.org",
    });
    expect(checkElement(phone, " +1 202 555 0143 ")).toEqual({
      ok: true,
      value: "+1 202 555 0143",
    });
  });
});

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

describe("an Attribute's settings", () => {
  it("names the types that take each key, a closed list of the contract", () => {
    expect(configKeyTypes).toEqual({
      options: ["select", "multi_select"],
      max: ["rating"],
      currency: ["currency"],
      object_id: ["record_reference"],
      decimal_places: ["number", "currency"],
    });
  });

  it("takes decimal places from 0 to 4 and refuses any other at its key", () => {
    for (const places of [0, 1, 2, 3, 4])
      expect(AttributeConfig.safeParse({ decimal_places: places }).success).toBe(true);
    for (const places of [5, -1, 1.5, "2"]) {
      const issues = AttributeConfig.safeParse({ decimal_places: places }).error?.issues;
      expect(issues?.map((i) => [i.path, i.message])).toEqual([
        [["decimal_places"], "Decimal places are a whole number from 0 to 4."],
      ]);
    }
  });

  it("reads any stored decimal places, so one bad row fails no read", () => {
    expect(StoredAttributeConfig.parse({ decimal_places: 1.5 })).toEqual({ decimal_places: 1.5 });
  });
});
