import { uuidv7 } from "@ofrecord/db/ids";
import type {
  FormField,
  FormResponseRow,
  FormRow,
  FormSchema,
  FormVersionRow,
  Issue,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/forms";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { mayDefine } from "../cases/load-state.ts";
import { invalid, invalidFields, isServiceError, notFound, slugTaken } from "../errors.ts";
import { pagedRows } from "../pagination.ts";
import { checkElement, type TypedField } from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { nextVersionNumber, setCurrentVersion } from "../versions.ts";

/** Forms (docs/api-surface.md, Evidence, Documents, Forms): a header, immutable versions, and responses. */
const formColumns = sql`id, project_id, name, slug, current_version_id, archived_at, created_at, updated_at`;
const versionColumns = sql`id, form_id, version_number, schema, schema_version, saved_by_actor_id, created_at`;
const responseColumns = sql`id, project_id, form_version_id, values, submitted_by_actor_id, channel, submitted_at, created_at`;

async function loadForm(tx: Tx, formId: string) {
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

/**
 * The intake Form a Process names by slug, as `start-case` reads it: the Project's own, else the
 * Organization's, not archived; undefined when there is none. `lock` holds it against a change.
 */
export function findIntakeForm(tx: Tx, projectId: string, slug: string, lock = sql``) {
  return one<{ id: string; name: string; current_version_id: string | null }>(
    tx,
    sql`SELECT id, name, current_version_id FROM forms WHERE slug = ${slug} AND archived_at IS NULL AND (project_id IS NULL OR project_id = ${projectId})
         ORDER BY project_id NULLS LAST LIMIT 1 ${lock}`,
  );
}

/**
 * Values against a Form schema, every field checked: required fields present, each value of its
 * field's type. Answers the values as stored and each field's problem at `[prefix, slug]`, in the
 * form's order, then any value for a field the form lacks.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function checkFormValues(
  schema: FormSchema,
  values: Record<string, unknown>,
  prefix: string,
): { values: Record<string, unknown>; issues: Issue[] } {
  const out: Record<string, unknown> = {};
  const issues: Issue[] = [];
  for (const f of schema.fields) {
    const v = values[f.slug];
    if (isEmpty(v, f.type)) {
      if (f.required) issues.push({ path: [prefix, f.slug], message: `${f.label} is required.` });
      continue;
    }
    try {
      out[f.slug] = f.type === "multi_select" ? checkMulti(f, v) : checkElement(typed(f), v);
    } catch (error) {
      if (!isServiceError(error, "invalid")) throw error;
      issues.push({ path: [prefix, f.slug], message: error.message });
    }
  }
  const slugs = new Set(schema.fields.map((f) => f.slug));
  for (const key of Object.keys(values)) {
    if (!slugs.has(key))
      issues.push({ path: [prefix, key], message: `The form has no field named ${key}.` });
  }
  return { values: out, issues };
}

/** No answer: nothing, blank text, no option chosen, or an amount without one. */
const isEmpty = (v: unknown, type: string): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && v.trim() === "") ||
  (Array.isArray(v) && v.length === 0) ||
  (type === "currency" && typeof v === "object" && isEmpty((v as { amount?: unknown }).amount, ""));

/** A Form field checks its values by the same type rules as an Attribute, its currency in its configuration. */
const typed = (f: FormField): TypedField => ({
  name: f.label,
  type: f.type,
  config: { options: f.options ?? [], currency: f.currency },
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
  const inserted = await one<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO forms (id, organization_id, project_id, name, slug, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.projectId}, ${input.name}, ${input.slug}, ${ctx.actor.id})
        ON CONFLICT DO NOTHING RETURNING id`,
  );
  if (!inserted) throw slugTaken("form", input.slug, input.projectId);
  return inserted.id;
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

const listForms = implement(contracts.listForms, {
  scope: "handler",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof FormRow>>(
      ctx.tx,
      input,
      contracts.listForms.name,
      sql`id`,
      (p) => sql`SELECT ${formColumns} FROM forms
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

const getForm = implement(contracts.getForm, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "read");
    const current_version = form.current_version_id
      ? await loadFormVersion(ctx.tx, form.current_version_id)
      : null;
    return { form, current_version };
  },
});

const createForm = implement(contracts.createForm, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    await mayDefine(ctx, projectId);
    const id = await insertForm(ctx, { projectId, name: input.name, slug: input.slug });
    let form = await loadForm(ctx.tx, id);
    const current_version = input.schema ? await insertVersion(ctx, form, input.schema) : null;
    form = await loadForm(ctx.tx, id);
    return { form, current_version };
  },
});

const saveFormVersion = implement(contracts.saveFormVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    await mayDefine(ctx, form.project_id);
    return insertVersion(ctx, form, input.schema);
  },
});

const submitForm = implement(contracts.submitForm, {
  scope: "project",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    if (form.project_id && form.project_id !== input.project_id)
      throw notFound("That form was not found.");
    if (!form.current_version_id) throw invalid("The form has no version to respond to.");
    const version = await loadFormVersion(ctx.tx, form.current_version_id);
    const { values, issues } = checkFormValues(version.schema, input.values, "values");
    if (issues.length) throw invalidFields(issues);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO form_responses (id, organization_id, project_id, form_version_id, values, submitted_by_actor_id, channel, submitted_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${version.id}, ${jsonb(values)}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
    );
    return loadFormResponse(ctx.tx, id);
  },
});

async function loadFormResponse(tx: Tx, id: string) {
  const response = await one<z.input<typeof FormResponseRow>>(
    tx,
    sql`SELECT ${responseColumns} FROM form_responses WHERE id = ${id}`,
  );
  if (!response) throw notFound("That form response was not found.");
  return response;
}

const getFormResponse = implement(contracts.getFormResponse, {
  scope: "handler",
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
