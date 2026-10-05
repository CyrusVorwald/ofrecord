import { describe, expect, it } from "vitest";
import { FormField, NewFormSchema } from "./form.ts";

describe("a form field's currency", () => {
  it("is three capital letters on a currency field", () => {
    const amount = { slug: "amount", label: "Amount", type: "currency", currency: "USD" };
    expect(FormField.parse(amount)).toEqual(amount);
    expect(FormField.safeParse({ ...amount, currency: "usd" }).success).toBe(false);
    expect(FormField.safeParse({ ...amount, currency: "US" }).success).toBe(false);
  });

  it("is required on a currency field", () => {
    const result = FormField.safeParse({ slug: "amount", label: "Amount", type: "currency" });
    expect(result.error?.issues[0]).toMatchObject({
      path: ["currency"],
      message: "A currency field names its currency, and no other field takes one.",
    });
  });

  it("is refused on a field that is not a currency", () => {
    const result = FormField.safeParse({
      slug: "count",
      label: "Count",
      type: "number",
      currency: "USD",
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      path: ["currency"],
      message: "A currency field names its currency, and no other field takes one.",
    });
  });
});

describe("a new form's fields", () => {
  it("list options on a select field and on no other", () => {
    const message = "A select field lists its options, and no other field takes any.";
    for (const field of [
      { slug: "category", label: "Category", type: "select" },
      { slug: "vendor", label: "Vendor", type: "text", options: [{ id: "a", label: "A" }] },
    ])
      expect(
        NewFormSchema.safeParse({ schemaVersion: 1, fields: [field] }).error?.issues[0],
      ).toMatchObject({ path: ["fields", 0, "options"], message });
  });

  it("each take their own slug", () => {
    const vendor = { slug: "vendor", label: "Vendor", type: "text" };
    const result = NewFormSchema.safeParse({ schemaVersion: 1, fields: [vendor, vendor] });
    expect(result.error?.issues[0]).toMatchObject({
      path: ["fields", 1, "slug"],
      message: "Two fields cannot share the slug vendor.",
    });
  });
});
