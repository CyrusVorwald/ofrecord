import { uuidv7 } from "@ofrecord/db/ids";
import { type FormField, FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { slug } from "../inputs.ts";
import { page, pagedRows, pageInput } from "../pagination.ts";
import { checkElement, type TypedField } from "../records/values.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { nextVersionNumber, setCurrentVersion } from "../versions.ts";

/** Forms (docs/api-surface.md, Evidence, Documents, Forms): a header, immutable versions, and responses. */
export const FormRow = z.object({
  id: z.string(),
  project_id: z.string().nullable(),
  name: z.string(),
  slug: z.string(),
  current_version_id: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const FormVersionRow = z.object({
  id: z.string(),
  form_id: z.string(),
  version_number: z.number(),
  schema: FormSchema,
  schema_version: z.number(),
  saved_by_actor_id: z.string(),
  created_at: z.string(),
});

export const FormResponseRow = z.object({
  id: z.string(),
  project_id: z.string(),
  form_version_id: z.string(),
  values: z.record(z.string(), z.unknown()),
  submitted_by_actor_id: z.string(),
  channel: z.string(),
  submitted_at: z.string(),
  created_at: z.string(),
});

const formColumns = sql`id, project_id, name, slug, current_version_id, archived_at, created_at, updated_at`;
const versionColumns = sql`id, form_id, version_number, schema, schema_version, saved_by_actor_id, created_at`;
const responseColumns = sql`id, project_id, form_version_id, values, submitted_by_actor_id, channel, submitted_at, created_at`;

export async function loadForm(tx: Tx, formId: string) {
  const form = await one<z.input<typeof FormRow>>(
    tx,
    sql`SELECT ${formColumns} FROM forms WHERE id = ${formId}`,
  );
  if (!form) throw notFound("That form was not found.");
  return form;
}

export async function loadFormVersion(tx: Tx, versionId: string) {
  const version = await one<z.input<typeof FormVersionRow>>(
    tx,
    sql`SELECT ${versionColumns} FROM form_versions WHERE id = ${versionId}`,
  );
  if (!version) throw notFound("That form version was not found.");
  return version;
}

/** Values against a Form schema: required fields present, each value of its field's type. */
export function checkFormValues(
  schema: FormSchema,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const fields = new Map(schema.fields.map((f) => [f.slug, f]));
  for (const key of Object.keys(values)) {
    if (!fields.has(key)) throw invalid(`The form has no field named ${key}.`);
  }
  for (const f of schema.fields) {
    const v = values[f.slug];
    if (v === undefined || v === null || v === "") {
      if (f.required) throw invalid(`${f.label} is required.`);
      continue;
    }
    out[f.slug] = f.type === "multi_select" ? checkMulti(f, v) : checkElement(typed(f), v);
  }
  return out;
}

/** A Form field checks its values by the same type rules as an Attribute. */
const typed = (f: FormField): TypedField => ({
  name: f.label,
  type: f.type,
  config: { options: f.options ?? [] },
});

function checkMulti(f: FormField, v: unknown) {
  if (!Array.isArray(v)) throw invalid(`${f.label} takes a list of options.`);
  return v.map((e) => checkElement(typed(f), e));
}

async function insertVersion(
  ctx: OperationContext,
  form: z.input<typeof FormRow>,
  schema: FormSchema,
) {
  const parent = { table: sql`forms`, id: form.id };
  const versionNumber = await nextVersionNumber(ctx.tx, parent, {
    table: sql`form_versions`,
    parentColumn: sql`form_id`,
  });
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO form_versions (id, organization_id, project_id, form_id, version_number, schema, schema_version, saved_by_actor_id, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${form.project_id}, ${form.id}, ${versionNumber}, ${jsonb(schema)}, 1, ${ctx.actor.id}, ${ctx.actor.id})`,
  );
  await setCurrentVersion(ctx.tx, parent, id);
  return loadFormVersion(ctx.tx, id);
}

async function insertForm(
  ctx: OperationContext,
  input: { projectId: string | null; name: string; slug: string },
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO forms (id, organization_id, project_id, name, slug, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.name}, ${input.slug}, ${ctx.actor.id})`,
  );
  return id;
}

/**
 * The Project's Form with a slug, created with its first version when the Project has none; an
 * existing Form keeps its versions. Answers its id.
 */
export async function ensureForm(
  ctx: OperationContext,
  projectId: string,
  input: { slug: string; name: string; schema: FormSchema },
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM forms WHERE slug = ${input.slug} AND project_id = ${projectId}`,
  );
  if (existing) return existing.id;
  const id = await insertForm(ctx, { projectId, name: input.name, slug: input.slug });
  await insertVersion(ctx, await loadForm(ctx.tx, id), input.schema);
  return id;
}

export const listForms = defineOperation({
  name: "list-forms",
  group: "forms",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/forms",
  input: z.object({ project_id: z.string().nullable().optional(), ...pageInput }),
  output: page(FormRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The forms the caller can see.",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof FormRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) => sql`SELECT ${formColumns} FROM forms
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const getForm = defineOperation({
  name: "get-form",
  group: "forms",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/forms/{form_id}",
  input: z.object({ form_id: z.string() }),
  output: z.object({ form: FormRow, current_version: FormVersionRow.nullable() }),
  permissions: ["project.read"],
  phase: 1,
  description: "One form with its current version.",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "read");
    const current_version = form.current_version_id
      ? await loadFormVersion(ctx.tx, form.current_version_id)
      : null;
    return { form, current_version };
  },
});

export const createForm = defineOperation({
  name: "create-form",
  group: "forms",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/forms",
  input: z.object({
    project_id: z.string().nullable().optional(),
    name: z.string().min(1),
    slug,
    schema: FormSchema.optional(),
  }),
  output: z.object({ form: FormRow, current_version: FormVersionRow.nullable() }),
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the form {name}.",
  phase: 1,
  description: "Creates a form, with its first version when a schema is given.",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    ctx.permissions.requireOn(projectId, "definitions");
    const id = await insertForm(ctx, { projectId, name: input.name, slug: input.slug });
    let form = await loadForm(ctx.tx, id);
    const current_version = input.schema ? await insertVersion(ctx, form, input.schema) : null;
    form = await loadForm(ctx.tx, id);
    return { form, current_version };
  },
});

export const saveFormVersion = defineOperation({
  name: "save-form-version",
  group: "forms",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/forms/{form_id}/versions",
  input: z.object({ form_id: z.string(), schema: FormSchema }),
  output: FormVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Save a new version of the form.",
  phase: 1,
  description: "Saves a new form version and makes it current; earlier versions stay.",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "definitions");
    return insertVersion(ctx, form, input.schema);
  },
});

export const submitForm = defineOperation({
  name: "submit-form",
  group: "forms",
  kind: "write",
  scope: "project",
  tier: 2,
  method: "POST",
  path: "/forms/{form_id}/responses",
  input: z.object({
    form_id: z.string(),
    project_id: z.string(),
    values: z.record(z.string(), z.unknown()),
  }),
  output: FormResponseRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Submit the form.",
  phase: 1,
  description: "Records a response to the form's current version.",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    if (form.project_id && form.project_id !== input.project_id)
      throw notFound("That form was not found.");
    if (!form.current_version_id) throw invalid("The form has no version to respond to.");
    const version = await loadFormVersion(ctx.tx, form.current_version_id);
    const values = checkFormValues(version.schema, input.values);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO form_responses (id, organization_id, project_id, form_version_id, values, submitted_by_actor_id, channel, submitted_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${version.id}, ${jsonb(values)}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
    );
    return loadFormResponse(ctx.tx, id);
  },
});

export async function loadFormResponse(tx: Tx, id: string) {
  const response = await one<z.input<typeof FormResponseRow>>(
    tx,
    sql`SELECT ${responseColumns} FROM form_responses WHERE id = ${id}`,
  );
  if (!response) throw notFound("That form response was not found.");
  return response;
}

export const getFormResponse = defineOperation({
  name: "get-form-response",
  group: "forms",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/form-responses/{form_response_id}",
  input: z.object({ form_response_id: z.string() }),
  output: FormResponseRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One form response.",
  async handler(ctx, input) {
    const response = await loadFormResponse(ctx.tx, input.form_response_id);
    ctx.require("project.read", response.project_id);
    return response;
  },
});

export const formOperations = [
  listForms,
  getForm,
  createForm,
  saveFormVersion,
  submitForm,
  getFormResponse,
];
