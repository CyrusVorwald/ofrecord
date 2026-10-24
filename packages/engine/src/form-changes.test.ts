import type { FormField, FormSchema } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { formChanges } from "./form-changes.ts";

const schema = (...fields: FormField[]): FormSchema => ({ schemaVersion: 1, fields });
const amount: FormField = { slug: "amount", label: "Amount", type: "currency", currency: "USD" };
const reason: FormField = { slug: "reason", label: "Reason for the purchase", type: "text" };
const category: FormField = {
  slug: "category",
  label: "Category",
  type: "select",
  options: [
    { id: "equipment", label: "Equipment" },
    { id: "services", label: "Services" },
    { id: "software", label: "Software" },
  ],
};

describe("formChanges", () => {
  it("adds every field against no version, each with what it asks for", () => {
    expect(formChanges(null, schema({ ...amount, required: true }, category))).toEqual([
      "Amount added, an amount of money, required.",
      "Category added, a choice of Equipment, Services, or Software.",
    ]);
  });

  it("says nothing between equal versions", () => {
    expect(formChanges(schema(amount, reason), schema(amount, reason))).toEqual([]);
  });

  it("says each change to a field by its label now, matched by slug", () => {
    const before = schema(amount, reason, category);
    const after = schema(
      { ...amount, label: "Total", currency: "EUR" },
      { ...reason, required: true, attribute: "why", description: "Say why." },
      {
        ...category,
        options: [
          { id: "equipment", label: "Equipment" },
          { id: "hardware", label: "Hardware" },
        ],
      },
    );
    expect(formChanges(before, after, { why: "Justification" })).toEqual([
      "Amount renamed to Total.",
      "Total is now in EUR.",
      "Reason for the purchase is now required.",
      "Reason for the purchase now saves to Justification.",
      "Reason for the purchase has new help text.",
      "Category now offers Hardware.",
      "Category no longer offers Services and Software.",
    ]);
  });

  it("says a new type, a field removed, and a new order", () => {
    const before = schema(amount, reason, category);
    const after = schema(category, { ...amount, type: "number", currency: undefined } as FormField);
    expect(formChanges(before, after)).toEqual([
      "Amount now asks for a number.",
      "Reason for the purchase removed.",
      "The fields are in a new order.",
    ]);
  });

  it("says a field no longer saved, required lifted, and help text dropped", () => {
    const before = schema({ ...reason, required: true, attribute: "why", description: "Why." });
    expect(formChanges(before, schema(reason))).toEqual([
      "Reason for the purchase is no longer required.",
      "Reason for the purchase no longer saves to a record.",
      "Reason for the purchase has no help text now.",
    ]);
  });

  it("says a text field now asked as a paragraph, and back", () => {
    const paragraph = { ...reason, multiline: true };
    expect(formChanges(schema(reason), schema(paragraph))).toEqual([
      "Reason for the purchase is now asked as a paragraph.",
    ]);
    expect(formChanges(schema(paragraph), schema(reason))).toEqual([
      "Reason for the purchase is now asked on one line.",
    ]);
    expect(formChanges(null, schema(paragraph))).toEqual([
      "Reason for the purchase added, a paragraph of text.",
    ]);
  });

  it("matches options by id: a renamed option is a rename, a reorder is said, and anything else is a change", () => {
    const options = category.options ?? [];
    const renamed = {
      ...category,
      options: options.map((o) => (o.id === "services" ? { ...o, label: "Consulting" } : o)),
    };
    expect(formChanges(schema(category), schema(renamed))).toEqual([
      "Category's option Services renamed to Consulting.",
    ]);
    const reordered = { ...category, options: [...options].reverse() };
    expect(formChanges(schema(category), schema(reordered))).toEqual([
      "Category's options are in a new order.",
    ]);
    // A field equal in every sentence but not in its stored form still says it changed.
    expect(formChanges(schema(category), schema({ ...category, extra: 1 } as FormField))).toEqual([
      "Category changed.",
    ]);
  });
});
