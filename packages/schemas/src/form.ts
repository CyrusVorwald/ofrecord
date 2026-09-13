import { z } from "zod";

/**
 * A Form version's `schema` (docs/data-model.md, forms). Fields are typed like Attributes so an
 * intake response can seed a Record: a field with `attribute` writes its value to that Attribute
 * of the Process's Object. Values are keyed by field slug.
 */
export const formFieldTypes = [
  "text",
  "number",
  "currency",
  "date",
  "timestamp",
  "checkbox",
  "select",
  "multi_select",
  "email",
  "phone",
] as const;

export const FormField = z.strictObject({
  slug: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().min(1),
  type: z.enum(formFieldTypes),
  required: z.boolean().optional(),
  description: z.string().optional(),
  options: z.array(z.strictObject({ id: z.string().min(1), label: z.string().min(1) })).optional(),
  /** Attribute slug of the Process's Object the value is written to on `start-case`. */
  attribute: z.string().optional(),
});
export type FormField = z.infer<typeof FormField>;

export const FormSchema = z.strictObject({
  schemaVersion: z.literal(1),
  fields: z.array(FormField).min(1),
});
export type FormSchema = z.infer<typeof FormSchema>;
