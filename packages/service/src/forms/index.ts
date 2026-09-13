import { uuidv7 } from "@ofrecord/db/ids";
import { type FormField, FormSchema } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { decodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { checkElement } from "../records/values.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";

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
const slug = z.string().regex(/^[a-z][a-z0-9_-]*$/);

const requireDefinitions = (ctx: OperationContext, projectId: string | null) =>
  ctx.require(
    projectId === null ? "org.definitions.manage" : "project.definitions.manage",
    projectId,
  );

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
    out[f.slug] = f.type === "multi_select" ? checkMulti(f, v) : checkElement(asAttribute(f), v);
  }
  return out;
}

const asAttribute = (f: FormField) => ({
  id: f.slug,
  object_id: null,
  process_id: null,
  slug: f.slug,
  name: f.label,
  type: f.type,
  is_required: f.required ?? false,
  is_unique: false,
  is_multi_value: false,
  is_builtin: false,
  config: { options: f.options ?? [] },
  archived_at: null,
});

function checkMulti(f: FormField, v: unknown) {
  if (!Array.isArray(v)) throw invalid(`${f.label} takes a list of options.`);
  return v.map((e) => checkElement(asAttribute(f), e));
}

async function insertVersion(
  ctx: OperationContext,
  form: z.input<typeof FormRow>,
  schema: FormSchema,
) {
  await ctx.tx.execute(sql`SELECT id FROM forms WHERE id = ${form.id} FOR UPDATE`);
  const last = await one<{ n: number }>(
    ctx.tx,
    sql`SELECT COALESCE(MAX(version_number), 0)::int AS n FROM form_versions WHERE form_id = ${form.id}`,
  );
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO form_versions (id, organization_id, project_id, form_id, version_number, schema, schema_version, saved_by_actor_id, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${form.project_id}, ${form.id}, ${(last?.n ?? 0) + 1}, ${jsonb(schema)}, 1, ${ctx.actor.id}, ${ctx.actor.id})`,
  );
  await ctx.tx.execute(sql`UPDATE forms SET current_version_id = ${id} WHERE id = ${form.id}`);
  return loadFormVersion(ctx.tx, id);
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
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof FormRow>>(
      ctx.tx,
      sql`SELECT ${formColumns} FROM forms
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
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
    if (form.project_id) ctx.require("project.read", form.project_id);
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
    requireDefinitions(ctx, projectId);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO forms (id, organization_id, project_id, name, slug, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.name}, ${input.slug}, ${ctx.actor.id})`,
    );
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
    requireDefinitions(ctx, form.project_id);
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
