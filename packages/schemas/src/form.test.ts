import { describe, expect, it } from "vitest";
import { FormField } from "./form.ts";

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
