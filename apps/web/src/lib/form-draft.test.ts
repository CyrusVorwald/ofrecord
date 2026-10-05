import type { FormSchema } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import {
  addField,
  moveField,
  problemsOfForm,
  removeField,
  savedSchema,
  standIn,
  updateField,
} from "./form-draft";

const schema: FormSchema = {
  schemaVersion: 1,
  fields: [
    { slug: "reason", label: "Reason", type: "text", required: true },
    { slug: "amount", label: "Amount", type: "currency", currency: "USD", attribute: "amount" },
  ],
};
const saved = new Set(["reason", "amount"]);
const slugs = (s: FormSchema) => s.fields.map((f) => f.slug);

describe("a form's draft", () => {
  it("names a field from its label at the save until a version holds it, then never again", () => {
    let draft = addField(schema, standIn(schema, saved));
    draft = updateField(draft, "new_1", { label: "Cost centre" });
    expect(slugs(savedSchema(draft, saved))).toEqual(["reason", "amount", "cost_centre"]);
    draft = updateField(draft, "new_1", { label: "2nd quote" });
    expect(slugs(savedSchema(draft, saved))).toEqual(["reason", "amount", "field_2nd_quote"]);
    // A saved field keeps its slug whatever its label becomes.
    draft = updateField(draft, "reason", { label: "Why" });
    expect(slugs(savedSchema(draft, saved))[0]).toBe("reason");
    // Two new fields of one label, or one a removed field's, take numbers of their own, as does
    // a label that slugs as a stand-in; a label of nothing names a field "field".
    draft = removeField(draft, "reason");
    draft = updateField(addField(draft, standIn(draft, saved)), "new_2", { label: "Reason" });
    draft = updateField(draft, "new_1", { label: "Reason" });
    expect(slugs(savedSchema(draft, saved))).toEqual(["amount", "reason_2", "reason_3"]);
    draft = updateField(draft, "new_1", { label: "New 1" });
    draft = updateField(addField(draft, standIn(draft, saved)), "new_3", { label: "" });
    expect(slugs(savedSchema(draft, saved))).toEqual(["amount", "new_1_2", "reason_2", "field"]);
  });

  it("keeps a stand-in apart from every slug a version holds, after a re-base too", () => {
    const rebased = new Set([...saved, "new_1", "cost_centre"]);
    const draft = updateField(addField(schema, standIn(schema, rebased)), "new_2", {
      label: "Cost centre",
    });
    expect(slugs(savedSchema(draft, rebased))).toEqual(["reason", "amount", "cost_centre_2"]);
  });

  it("moves a field past the one beside it, and no further than the ends", () => {
    expect(slugs(moveField(schema, "amount", -1))).toEqual(["amount", "reason"]);
    expect(moveField(schema, "amount", 1)).toBe(schema);
    expect(moveField(schema, "reason", -1)).toBe(schema);
    expect(moveField(schema, "missing", 1)).toBe(schema);
  });

  it("removes a field", () => {
    expect(slugs(removeField(schema, "reason"))).toEqual(["amount"]);
  });

  it("deletes what an edit empties, and what a new type no longer takes", () => {
    const edited = updateField(schema, "reason", { required: false, description: "" });
    expect(edited.fields[0]).toEqual({ slug: "reason", label: "Reason", type: "text" });
    expect(updateField(schema, "reason", { label: "" }).fields[0]?.label).toBe("");
    expect(updateField(schema, "amount", { type: "number" }).fields[1]).toEqual({
      slug: "amount",
      label: "Amount",
      type: "number",
    });
    const choice = updateField(addField(schema, "kind"), "kind", { type: "select" });
    const options = updateField(choice, "kind", { options: [{ id: "a", label: "A" }] });
    expect(updateField(options, "kind", { type: "multi_select" }).fields[2]?.options).toEqual([
      { id: "a", label: "A" },
    ]);
    expect(updateField(options, "kind", { type: "text" }).fields[2]).toEqual({
      slug: "kind",
      label: "",
      type: "text",
    });
  });
});

describe("a save's problems", () => {
  const answer = (issues: { path: (string | number)[]; message: string }[]) =>
    new ApiError(400, {
      error: { code: "invalid", message: "Fields need changes.", request_id: null },
      issues,
    });

  it("are marked on each field by its index, a slug's at its label, an option's place kept", () => {
    expect(
      problemsOfForm(
        answer([
          { path: ["schema", "fields", 0, "label"], message: "Enter a label." },
          { path: ["schema", "fields", 0, "slug"], message: "Two fields have the slug why." },
          { path: ["schema", "fields", 1, "slug"], message: "Two fields have the slug why." },
          {
            path: ["schema", "fields", 2, "options", 1, "label"],
            message: "Each option needs a label.",
          },
          { path: ["schema", "fields"], message: "Add a field." },
          { path: ["form_id"], message: "Sentinel." },
        ]),
      ),
    ).toEqual({
      fields: {
        0: { label: "Enter a label." },
        1: { label: "Two fields have the slug why." },
        2: { options: "Each option needs a label." },
      },
      options: { 2: 1 },
      other: ["Add a field.", "Sentinel."],
    });
  });

  it("are none for an answer that is not a 400", () => {
    expect(problemsOfForm(new Error("Network"))).toBeNull();
    expect(
      problemsOfForm(
        new ApiError(409, { error: { code: "conflict", message: "Taken.", request_id: null } }),
      ),
    ).toBeNull();
  });
});
