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

/** A select's options, by id and label, as a Form field and an Attribute's `config` hold them. */
export const SelectOptions = z.array(z.object({ id: z.string().min(1), label: z.string().min(1) }));

export const FormField = z
  .strictObject({
    slug: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1),
    type: z.enum(formFieldTypes),
    required: z.boolean().optional(),
    description: z.string().optional(),
    options: SelectOptions.optional(),
    /** Attribute slug of the Process's Object the value is written to on `start-case`. */
    attribute: z.string().optional(),
    /** A currency field's one currency, as an ISO 4217 code; a value in another is refused. */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, "must be three capital letters")
      .optional(),
  })
  .refine((f) => (f.currency !== undefined) === (f.type === "currency"), {
    message: "A currency field names its currency, and no other field takes one.",
    path: ["currency"],
  })
  .meta({ id: "FormField" });
export type FormField = z.infer<typeof FormField>;

export const FormSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    fields: z.array(FormField).min(1),
  })
  .meta({ id: "FormSchema" });
export type FormSchema = z.infer<typeof FormSchema>;

/**
 * A schema as `create-form` and `save-form-version` take it: a select field lists its options and
 * no other takes any, and each field has its own slug. Stored versions are read as written.
 */
export const NewFormSchema = FormSchema.superRefine((schema, ctx) => {
  const seen = new Set<string>();
  schema.fields.forEach((f, i) => {
    if ((f.type === "select" || f.type === "multi_select") !== (f.options?.length ?? 0) > 0)
      ctx.addIssue({
        code: "custom",
        message: "A select field lists its options, and no other field takes any.",
        path: ["fields", i, "options"],
      });
    if (seen.has(f.slug))
      ctx.addIssue({
        code: "custom",
        message: `Two fields cannot share the slug ${f.slug}.`,
        path: ["fields", i, "slug"],
      });
    seen.add(f.slug);
  });
}).meta({ id: "NewFormSchema" });
