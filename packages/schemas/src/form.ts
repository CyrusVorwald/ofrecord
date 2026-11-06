import { z } from "zod";
import type { Issue } from "./envelope.ts";
import { currencyCode } from "./inputs.ts";
import { FORM_FIELDS_MAX, FORM_LABEL_MAX, NEW_FORM_FIELDS_MAX, OPTIONS_MAX } from "./limits.ts";
import { formFieldTypes } from "./lists.ts";

/**
 * A select's options, by id and label, as a Form field and an Attribute's `config` hold them, read
 * as stored: a request's maximum never empties a select already saved.
 */
export const StoredOptions = z.array(
  z.strictObject({
    id: z.string({ error: "Each option needs an id." }).min(1, "Each option needs an id."),
    label: z
      .string({ error: "Each option needs a label." })
      .regex(/\S/, "Each option needs a label."),
  }),
);

/** A select's options as a request sets them, at most `OPTIONS_MAX` (runtime R5-1). */
export const SelectOptions = StoredOptions.max(
  OPTIONS_MAX,
  `A field offers at most ${OPTIONS_MAX.toLocaleString("en-US")} options.`,
);

/** A choice's options missing or an id held twice, at its path; null when neither. */
export function optionsIssue(options: readonly { id: string }[] | undefined): Issue | null {
  if (!options?.length) return { path: ["options"], message: "Add an option." };
  const ids = options.map((o) => o.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  return twice === undefined
    ? null
    : { path: ["options"], message: `Two options have the id ${twice}.` };
}

const choiceTypes: readonly string[] = ["select", "multi_select"];

/**
 * A Form version's `schema` (docs/data-model.md, forms). Fields are typed like Attributes so an
 * intake response can seed a Record: a field with `attribute` writes its value to that Attribute
 * of the Process's Object. Values are keyed by field slug. Every problem is named at its path.
 */
export const FormField = z
  .strictObject({
    slug: z
      .string()
      .regex(
        /^[a-z][a-z0-9_]*$/,
        "A field's slug is lowercase letters, digits, and underscores, and starts with a letter.",
      ),
    label: z.string().regex(/\S/, "Enter a label."),
    type: z.enum(formFieldTypes),
    required: z.boolean().optional(),
    description: z.string().optional(),
    options: SelectOptions.optional(),
    /** Attribute slug of the Process's Object the value is written to on `start-case`. */
    attribute: z.string().optional(),
    /** A currency field's one currency, as an ISO 4217 code; a value in another is refused. */
    currency: currencyCode.optional(),
    /**
     * A text field asked as a paragraph, several lines, rather than one (wave 7, authoring A22);
     * the answer is text either way, so the Attribute it saves to is unchanged.
     */
    multiline: z.boolean().optional(),
  })
  .superRefine((f, ctx) => {
    if ((f.currency !== undefined) !== (f.type === "currency"))
      ctx.addIssue({
        code: "custom",
        message: "A currency field names its currency, and no other field takes one.",
        path: ["currency"],
      });
    // A record field has no Object of its own: the Attribute it saves to names it.
    if (f.type === "record_reference" && !f.attribute)
      ctx.addIssue({
        code: "custom",
        message: "A record field saves to an attribute.",
        path: ["attribute"],
      });
    if (f.multiline && f.type !== "text")
      ctx.addIssue({
        code: "custom",
        message: "Only a text field is asked as a paragraph.",
        path: ["multiline"],
      });
    const options = choiceTypes.includes(f.type)
      ? optionsIssue(f.options)
      : f.options && { path: ["options"], message: "Only a choice field takes options." };
    if (options) ctx.addIssue({ ...options, code: "custom" });
  })
  .meta({ id: "FormField" });
export type FormField = z.infer<typeof FormField>;

export const FormSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    fields: z
      .array(FormField)
      .min(1, "Add a field.")
      .max(FORM_FIELDS_MAX, `A form has at most ${FORM_FIELDS_MAX} fields.`),
  })
  .superRefine((s, ctx) => {
    s.fields.forEach((f, i) => {
      if (s.fields.findIndex((g) => g.slug === f.slug) < i)
        ctx.addIssue({
          code: "custom",
          message: `Two fields have the slug ${f.slug}.`,
          path: ["fields", i, "slug"],
        });
    });
  })
  .meta({ id: "FormSchema" });
export type FormSchema = z.infer<typeof FormSchema>;

/**
 * A schema as an author saves one: at most `NEW_FORM_FIELDS_MAX` fields, each label at most
 * `FORM_LABEL_MAX` characters. A stored version is read by FormSchema, so one saved before the
 * limits still reads.
 */
export const NewFormSchema = FormSchema.superRefine((s, ctx) => {
  if (s.fields.length > NEW_FORM_FIELDS_MAX)
    ctx.addIssue({
      code: "custom",
      path: ["fields"],
      message: `A form has at most ${NEW_FORM_FIELDS_MAX} fields.`,
    });
  s.fields.forEach((f, i) => {
    if (f.label.length > FORM_LABEL_MAX)
      ctx.addIssue({
        code: "custom",
        path: ["fields", i, "label"],
        message: `A label is at most ${FORM_LABEL_MAX} characters.`,
      });
  });
});
