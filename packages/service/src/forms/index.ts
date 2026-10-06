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
import { mayDefine, refuseArchived } from "../cases/load-state.ts";
import { invalid, invalidFields, isServiceError, notFound, slugTaken } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { pagedRows } from "../pagination.ts";
import { checkElement, type TypedField } from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { nextVersionNumber, refuseStaleBase } from "../versions.ts";

/** Forms (docs/api-surface.md, Evidence, Documents, Forms): a header, immutable versions, and responses. */
const formColumns = sql`id, project_id, name, slug, current_version_id, archived_at, created_at, updated_at`;
const versionColumns = sql`id, form_id, version_number, schema, schema_version, created_by_actor_id AS saved_by_actor_id, created_at`;
const responseColumns = sql`id, project_id, form_version_id, values, created_by_actor_id AS submitted_by_actor_id, channel, submitted_at, created_at`;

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

const formVersions = { table: sql`form_versions`, parentColumn: sql`form_id` };

/** Saves version n+1 and moves the pointer; with `base` (null for none), refuses a save after another. */
async function insertVersion(
  ctx: OperationContext,
  form: { id: string; project_id: string | null; name: string },
  schema: FormSchema,
  base?: string | null,
) {
  const parent = { table: sql`forms`, id: form.id, name: form.name };
  await refuseStaleBase(ctx.tx, parent, formVersions, base, {
    code: "form-changed",
    missing: "That form version was not found.",
  });
  const versionNumber = await nextVersionNumber(ctx.tx, parent, formVersions);
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO form_versions (id, organization_id, project_id, form_id, version_number, schema, schema_version, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${form.project_id}, ${form.id}, ${versionNumber}, ${jsonb(schema)}, ${schema.schemaVersion}, ${ctx.actor.id})`,
  );
  await ctx.tx.execute(sql`UPDATE forms SET current_version_id = ${id} WHERE id = ${form.id}`);
  await emitEvents(ctx.tx, scopeOf(ctx), [
    {
      type: "form_version.saved",
      subjectId: id,
      projectId: form.project_id,
      payload: { form_id: form.id, version_number: versionNumber },
    },
  ]);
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
  await insertVersion(ctx, { id, project_id: projectId, name: input.name }, input.schema);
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

const listFormVersions = implement(contracts.listFormVersions, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "read");
    return pagedRows<z.input<typeof FormVersionRow>>(
      ctx.tx,
      input,
      contracts.listFormVersions.name,
      sql`id`,
      (p) =>
        sql`SELECT ${versionColumns} FROM form_versions WHERE form_id = ${form.id} AND ${p.after} ${p.tail}`,
    );
  },
});

const createForm = implement(contracts.createForm, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    await mayDefine(ctx, projectId);
    const id = await insertForm(ctx, { projectId, name: input.name, slug: input.slug });
    const current_version = input.schema
      ? await insertVersion(ctx, { id, project_id: projectId, name: input.name }, input.schema)
      : null;
    const form = await loadForm(ctx.tx, id);
    return { form, current_version };
  },
});

/**
 * Refuses a field that saves to a slug no attribute of the object of a process taking the form in
 * has, or has as another type, as `start-case` would refuse every case that fills it: each open process whose current version names the
 * form's slug as its intake where the form is the one that slug finds. An archived attribute is
 * one `start-case` names as archived.
 */
async function refuseMissingAttributes(tx: Tx, form: z.input<typeof FormRow>, schema: FormSchema) {
  const objects = await rows<{
    name: string;
    attributes: Record<string, { name: string; type: string }> | null;
  }>(
    tx,
    sql`SELECT o.name, (SELECT json_object_agg(a.slug, json_build_object('name', a.name, 'type', a.type)) FROM attributes a WHERE a.object_id = o.id) AS attributes
          FROM objects o
         WHERE o.id IN (SELECT p.object_id FROM processes p JOIN process_versions v ON v.id = p.current_version_id
                         WHERE v.definition->>'intake' = ${form.slug} AND p.archived_at IS NULL
                           AND ${form.project_id ? sql`p.project_id = ${form.project_id}` : sql`NOT EXISTS (SELECT 1 FROM forms f WHERE f.slug = ${form.slug} AND f.project_id = p.project_id AND f.archived_at IS NULL)`})
         ORDER BY o.name`,
  );
  const issues = schema.fields.flatMap(({ attribute, type }, i) => {
    const messages = objects.flatMap(({ name, attributes }) => {
      const a = attribute ? attributes?.[attribute] : undefined;
      if (attribute && !a) return [`${name} has no attribute ${attribute}.`];
      return !a || a.type === type
        ? []
        : [`${a.name} is a different type, so this field cannot save to it.`];
    });
    return messages
      .slice(0, 1)
      .map((message) => ({ path: ["schema", "fields", i, "attribute"], message }));
  });
  if (issues.length) throw invalidFields(issues);
}

const saveFormVersion = implement(contracts.saveFormVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    await mayDefine(ctx, form.project_id);
    await refuseMissingAttributes(ctx.tx, form, input.schema);
    return insertVersion(ctx, form, input.schema, input.base_version_id);
  },
});

const submitForm = implement(contracts.submitForm, {
  scope: "project",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    if (form.project_id && form.project_id !== input.project_id)
      throw notFound("That form was not found.");
    if (!form.current_version_id) throw invalid("The form has no version to respond to.");
    await refuseArchived(ctx.tx, input.project_id, "FOR KEY SHARE");
    const version = await loadFormVersion(ctx.tx, form.current_version_id);
    const { values, issues } = checkFormValues(version.schema, input.values, "values");
    if (issues.length) throw invalidFields(issues);
    const id = await insertFormResponse(ctx, input.project_id, version.id, values);
    return loadFormResponse(ctx.tx, id);
  },
});

/** A response to a Form version, as `submit-form` and a Case's intake store it. Answers its id. */
export async function insertFormResponse(
  ctx: OperationContext,
  projectId: string,
  formVersionId: string,
  values: Record<string, unknown>,
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO form_responses (id, organization_id, project_id, form_version_id, values, channel, submitted_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${formVersionId}, ${jsonb(values)}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
  );
  return id;
}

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
  listFormVersions,
  createForm,
  saveFormVersion,
  submitForm,
  getFormResponse,
];
