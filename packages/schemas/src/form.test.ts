import { describe, expect, it } from "vitest";
import { FormField, FormSchema } from "./form.ts";

describe("a form field's currency", () => {
  it("is three capital letters on a currency field", () => {
    const amount = { slug: "amount", label: "Amount", type: "currency", currency: "USD" };
    expect(FormField.parse(amount)).toEqual(amount);
    expect(FormField.safeParse({ ...amount, currency: "usd" }).success).toBe(false);
    expect(FormField.safeParse({ ...amount, currency: "US" }).success).toBe(false);
    for (const currency of ["XUSD", "USDX"]) {
      expect(FormField.safeParse({ ...amount, currency }).error?.issues[0]).toMatchObject({
        path: ["currency"],
        message: "must be three capital letters",
      });
    }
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

describe("a form's schema", () => {
  const problems = (fields: unknown[]) =>
    FormSchema.safeParse({ schemaVersion: 1, fields }).error?.issues.map((i) => [
      i.path.join("."),
      i.message,
    ]) ?? [];
  const text = (slug: string, label = slug) => ({ slug, label, type: "text" });
  const choice = (type: string, options?: unknown[]) => ({
    slug: "kind",
    label: "Kind",
    type,
    ...(options ? { options } : {}),
  });

  it("takes fields with distinct slugs, labelled, a choice with options and no other", () => {
    expect(problems([text("why"), choice("select", [{ id: "a", label: "A" }])])).toEqual([]);
    expect(problems([])).toEqual([["fields", "Add a field."]]);
    expect(problems([text("why", "")])).toEqual([["fields.0.label", "Enter a label."]]);
    expect(problems([text("why", "  ")])).toEqual([["fields.0.label", "Enter a label."]]);
    for (const slug of ["Why", "why-not"]) {
      expect(problems([{ ...text("why"), slug }])).toEqual([
        ["fields.0.slug", "A slug is lowercase letters, digits, and underscores."],
      ]);
    }
    expect(problems([text("why"), text("when"), text("why")])).toEqual([
      ["fields.2.slug", "Two fields have the slug why."],
    ]);
  });

  it("names a choice's options' problems at the options", () => {
    for (const type of ["select", "multi_select"]) {
      expect(problems([choice(type)])).toEqual([["fields.0.options", "Add an option."]]);
      expect(problems([choice(type, [])])).toEqual([["fields.0.options", "Add an option."]]);
    }
    for (const option of [{ id: "a", label: " " }, { id: "a" }]) {
      expect(problems([choice("select", [option])])).toEqual([
        ["fields.0.options.0.label", "Each option needs a label."],
      ]);
    }
    expect(problems([choice("select", [{ id: "", label: "A" }, { label: "B" }])])).toEqual([
      ["fields.0.options.0.id", "Each option needs an id."],
      ["fields.0.options.1.id", "Each option needs an id."],
    ]);
    expect(
      problems([
        choice("select", [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
          { id: "a", label: "C" },
        ]),
      ]),
    ).toEqual([["fields.0.options", "Two options have the id a."]]);
    expect(problems([choice("text", [{ id: "a", label: "A" }])])).toEqual([
      ["fields.0.options", "Only a choice field takes options."],
    ]);
  });
});
