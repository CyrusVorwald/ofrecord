import { describe, expect, it } from "vitest";
import type { FormField } from "./form.ts";
import {
  checkElement,
  checkFormValues,
  formValuesSchema,
  recordValueIssues,
  withDefaults,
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

  it("is any text as 2026-10-11 stored it, when the check is lenient", () => {
    const lenient = { contacts: "lenient" } as const;
    expect(checkElement(email, " not-an-email ", lenient)).toEqual({
      ok: true,
      value: " not-an-email ",
    });
    expect(checkElement(phone, "call me", lenient)).toEqual({ ok: true, value: "call me" });
  });

  it("never lets a default the check refuses block a new record", () => {
    const attribute = {
      ...email,
      slug: "email",
      is_required: false,
      is_multi_value: false,
      archived_at: null,
    };
    expect(withDefaults([{ ...attribute, default_value: "not-an-email" }], {})).toEqual({});
    expect(withDefaults([{ ...attribute, default_value: "a@example.org" }], {})).toEqual({
      email: "a@example.org",
    });
  });
});
