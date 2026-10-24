import { describe, expect, it } from "vitest";
import type { FormField } from "./form.ts";
import { checkFormValues, formValuesSchema, recordValueIssues } from "./value-checks.ts";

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
