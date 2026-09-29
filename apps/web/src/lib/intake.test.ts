import type { FormField, FormSchema } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { intakeValues } from "./intake";

const options = [
  { id: "equipment", label: "Equipment" },
  { id: "services", label: "Services" },
];
const fields: FormField[] = [
  { slug: "reason", label: "Reason", type: "text" },
  { slug: "count", label: "Count", type: "number" },
  { slug: "amount", label: "Amount", type: "currency", currency: "USD" },
  { slug: "needed_by", label: "Needed by", type: "date" },
  { slug: "call_at", label: "Call at", type: "timestamp" },
  { slug: "urgent", label: "Urgent", type: "checkbox" },
  { slug: "category", label: "Category", type: "select", options },
  { slug: "areas", label: "Areas", type: "multi_select", options },
  { slug: "contact", label: "Contact", type: "email" },
  { slug: "phone", label: "Phone", type: "phone" },
];
const schema: FormSchema = { schemaVersion: 1, fields };

/** The form's data as the browser reads it on submit: each entry as a control submits it. */
function formData(entries: [string, string][]) {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe("intakeValues", () => {
  it("shapes each of the ten types as the API takes it", () => {
    const values = intakeValues(
      schema,
      formData([
        ["reason", "Replacement laptops"],
        ["count", "12.5"],
        ["amount", "30,000.00"],
        ["needed_by", "2026-10-01"],
        ["call_at", "2026-10-01T09:30"],
        ["urgent", "true"],
        ["category", "equipment"],
        ["areas", "equipment"],
        ["areas", "services"],
        ["contact", "ada@example.com"],
        ["phone", "+1 555 0100"],
      ]),
    );
    expect(values).toEqual({
      reason: "Replacement laptops",
      count: 12.5,
      // The amount as typed, in the field's currency; the server reads the grouping.
      amount: { amount: "30,000.00", currency: "USD" },
      needed_by: "2026-10-01",
      // The browser's time zone gives the local time its offset.
      call_at: new Date("2026-10-01T09:30").toISOString(),
      urgent: true,
      category: { option_id: "equipment" },
      areas: [{ option_id: "equipment" }, { option_id: "services" }],
      contact: "ada@example.com",
      phone: "+1 555 0100",
    });
  });

  it("sends an unchecked checkbox as no", () => {
    expect(intakeValues(schema, formData([["urgent", "false"]]))).toEqual({ urgent: false });
  });

  it("leaves out what was left empty", () => {
    // A multi_select with nothing chosen submits no entry; spaces alone are empty too.
    const empty = fields.flatMap((f): [string, string][] =>
      f.type === "multi_select" ? [] : [[f.slug, f.type === "text" ? "  " : ""]],
    );
    expect(intakeValues(schema, formData(empty))).toEqual({});
  });

  it("sends what it cannot shape as typed, for the server to say why", () => {
    expect(
      intakeValues(
        schema,
        formData([
          ["count", "twelve"],
          ["call_at", "soon"],
        ]),
      ),
    ).toEqual({ count: "twelve", call_at: "soon" });
  });
});
