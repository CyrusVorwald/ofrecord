import { describe, expect, it } from "vitest";
import { FormField, FormSchema, NewFormSchema } from "./form.ts";

describe("a form field's currency", () => {
  it("is three capital letters on a currency field", () => {
    const amount = { slug: "amount", label: "Amount", type: "currency", currency: "USD" };
    expect(FormField.parse(amount)).toEqual(amount);
    expect(FormField.safeParse({ ...amount, currency: "usd" }).success).toBe(false);
    expect(FormField.safeParse({ ...amount, currency: "US" }).success).toBe(false);
    for (const currency of ["XUSD", "USDX"]) {
      expect(FormField.safeParse({ ...amount, currency }).error?.issues[0]).toMatchObject({
        path: ["currency"],
        message: "A currency is three capital letters, such as USD.",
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

describe("a form field asked as a paragraph (wave 7, authoring A22)", () => {
  it("is a text field's, and no other field's", () => {
    const reason = { slug: "reason", label: "Reason", type: "text", multiline: true };
    expect(FormField.parse(reason)).toEqual(reason);
    expect(
      FormField.safeParse({ slug: "n", label: "N", type: "number", multiline: true }).error
        ?.issues[0],
    ).toMatchObject({ path: ["multiline"], message: "Only a text field is asked as a paragraph." });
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
        [
          "fields.0.slug",
          "A field's slug is lowercase letters, digits, and underscores, and starts with a letter.",
        ],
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

  it("takes a record field only with the attribute it saves to", () => {
    const party = { slug: "party", label: "Party", type: "record_reference" };
    expect(problems([{ ...party, attribute: "party" }])).toEqual([]);
    const unsaved = [["fields.0.attribute", "A record field saves to an attribute."]];
    expect(problems([party])).toEqual(unsaved);
    expect(problems([{ ...party, attribute: "" }])).toEqual(unsaved);
  });
});

describe("a form's size", () => {
  const field = (i: number, label = `Field ${i}`) => ({ slug: `f${i}`, label, type: "text" });
  const form = (fields: object[]) => NewFormSchema.safeParse({ schemaVersion: 1, fields });
  const problems = (fields: object[]) =>
    form(fields).error?.issues.map((i) => [i.path, i.message]) ?? [];

  it("holds a label to 200 characters", () => {
    expect(form([field(0, "l".repeat(200))]).success).toBe(true);
    expect(problems([field(0, "l".repeat(201))])).toEqual([
      [["fields", 0, "label"], "A label is at most 200 characters."],
    ]);
  });

  it("holds a form to 200 fields", () => {
    const fields = (n: number) => Array.from({ length: n }, (_, i) => field(i));
    expect(form(fields(200)).success).toBe(true);
    expect(problems(fields(201))).toEqual([[["fields"], "A form has at most 200 fields."]]);
  });
});

describe("a stored form's size", () => {
  it("reads as it was saved, before the limits", () => {
    const fields = Array.from({ length: 201 }, (_, i) => ({
      slug: `f${i}`,
      label: "l".repeat(300),
      type: "text",
    }));
    expect(FormSchema.safeParse({ schemaVersion: 1, fields }).success).toBe(true);
  });
});
