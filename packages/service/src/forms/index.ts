import { uuidv7 } from "@ofrecord/db/ids";
import { formChanges, refusals, restoredSentence, verify } from "@ofrecord/engine";
import type {
  FormField,
  FormResponseRow,
  FormRow,
  FormSchema,
  FormVersionRow,
  Issue,
  ProcessDefinition,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/forms";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import {
  archiveDefinition,
  type CurrentDefinition,
  currentDefinitions,
  lockDefinitionRow,
  renameDefinition,
} from "../definitions/lifecycle.ts";
import { invalid, invalidFields, isServiceError, notFound, refused, slugTaken } from "../errors.ts";
import { definitionChanged } from "../events.ts";
import { idPage } from "../pagination.ts";
import { resolveReferences } from "../processes/references.ts";
import { mayDefine } from "../projects.ts";
import { checkElement, type TypedField } from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { jsonb, orgOrProject } from "../sql.ts";
import { clearVersionDraft } from "../unsent/index.ts";
import { refuseStaleBase, restoredFrom } from "../versions.ts";

/** Forms (docs/api-surface.md, Evidence, Documents, Forms): a header, immutable versions, and responses. */
const formColumns = sql`id, project_id, name, slug, current_version_id, archived_at, archived_by_actor_id, created_at, updated_at`;
const versionColumns = sql`id, form_id, version_number, schema, schema_version, restored_from_version_id, changes, reason, created_by_actor_id AS saved_by_actor_id, created_at`;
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
 * Organization's, not archived (review B1: an archived form takes no case in); undefined when there is none. `lock` holds it against a change.
 */
export function findIntakeForm(tx: Tx, projectId: string, slug: string, lock = sql``) {
  return one<{ id: string; name: string; current_version_id: string | null }>(
    tx,
    sql`SELECT id, name, current_version_id FROM forms WHERE slug = ${slug} AND (project_id IS NULL OR project_id = ${projectId})
           AND archived_at IS NULL
         ORDER BY project_id NULLS LAST LIMIT 1 ${lock}`,
  );
}

/** A field's value as stored, or its problem; nothing for an empty one the form does not require. */
function checkField(f: FormField, v: unknown): { value: unknown } | { message: string } | null {
  if (isEmpty(v, f.type)) return f.required ? { message: `${f.label} is required.` } : null;
  try {
    return { value: f.type === "multi_select" ? checkMulti(f, v) : checkElement(typed(f), v) };
  } catch (error) {
    if (!isServiceError(error, "invalid")) throw error;
    return { message: error.message };
  }
}

/**
 * Values against a Form schema, every field checked: required fields present, each value of its
 * field's type. Answers the values as stored and each field's problem at `[prefix, slug]`, in the
 * form's order, then any value for a field the form lacks.
 */
export function checkFormValues(
  schema: FormSchema,
  values: Record<string, unknown>,
  prefix: string,
): { values: Record<string, unknown>; issues: Issue[] } {
  const out: Record<string, unknown> = {};
  const issues: Issue[] = [];
  for (const f of schema.fields) {
    const checked = checkField(f, values[f.slug]);
    if (checked && "message" in checked) issues.push({ path: [prefix, f.slug], ...checked });
    else if (checked) out[f.slug] = checked.value;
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

/** The open processes whose current version takes in a form, as `start-case` finds it by slug. */
const takingProcesses = (form: { slug: string; project_id: string | null }) =>
  sql`SELECT p.object_id FROM processes p JOIN process_versions v ON v.id = p.current_version_id
       WHERE v.definition->>'intake' = ${form.slug}
         AND ${form.project_id ? sql`p.project_id = ${form.project_id}` : sql`NOT EXISTS (SELECT 1 FROM forms f WHERE f.slug = ${form.slug} AND f.project_id = p.project_id)`}`;

/** The names of the attributes a form's fields may save to, by slug: those of the objects of the processes taking it in. */
async function attributeNames(tx: Tx, form: { slug: string; project_id: string | null }) {
  const found = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT DISTINCT ON (slug) slug, name FROM attributes WHERE object_id IN (${takingProcesses(form)}) ORDER BY slug, name`,
  );
  return Object.fromEntries(found.map((a) => [a.slug, a.name]));
}

/** What `schema` changes from the form's version `fromId` (none: every field added), a sentence each (AU-10). */
async function changesFrom(
  tx: Tx,
  form: { slug: string; project_id: string | null },
  fromId: string | null,
  schema: FormSchema,
) {
  const before = fromId ? (await loadFormVersion(tx, fromId)).schema : null;
  return formChanges(before as FormSchema | null, schema, await attributeNames(tx, form));
}

/**
 * Saves version n+1 and moves the pointer; with `base` (null for none), refuses a save after
 * another; `restored`, the earlier version of the form it was restored from, is recorded on it.
 */
async function insertVersion(
  ctx: OperationContext,
  form: { id: string; project_id: string | null; name: string; slug: string },
  schema: FormSchema,
  saving: { base?: string | null | undefined; restored?: string; reason?: string } = {},
) {
  const { base, restored } = saving;
  const parent = { table: sql`forms`, id: form.id, name: form.name };
  const missing = "That form version was not found.";
  const restoredNumber = await restoredFrom(ctx.tx, form.id, formVersions, restored, missing);
  const { current, next: versionNumber } = await refuseStaleBase(
    ctx.tx,
    parent,
    formVersions,
    base,
    {
      code: "form-changed",
      missing,
      archived: refusals.definitionArchived("form", form.name),
    },
  );
  // What it changes from the version it replaces: the base, or the current one read under the lock (AU-10).
  const changes = [
    ...(restoredNumber === undefined ? [] : [restoredSentence(restoredNumber)]),
    ...(await changesFrom(ctx.tx, form, base === undefined ? current : base, schema)),
  ];
  const version = await exactlyOne<z.input<typeof FormVersionRow>>(
    ctx.tx,
    sql`INSERT INTO form_versions (id, organization_id, project_id, form_id, version_number, schema, schema_version, restored_from_version_id, changes, reason, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${form.project_id}, ${form.id}, ${versionNumber}, ${jsonb(schema)}, ${schema.schemaVersion}, ${restored ?? null}, ${jsonb(changes)}, ${saving.reason || null}, ${ctx.actor.id})
        RETURNING ${versionColumns}`,
    "form version",
  );
  await ctx.tx.execute(
    sql`UPDATE forms SET current_version_id = ${version.id} WHERE id = ${form.id}`,
  );
  definitionChanged(ctx, "form", form.id, form.project_id, versionNumber);
  return version;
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
  definitionChanged(ctx, "form", inserted.id, input.projectId);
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
  return makeForm(ctx, projectId, input);
}

/** A new Form of the Project with its first version, its slug taken or refused as a 409 (review N2). */
export async function makeForm(
  ctx: OperationContext,
  projectId: string,
  input: { slug: string; name: string; schema: FormSchema },
): Promise<string> {
  const id = await insertForm(ctx, { projectId, name: input.name, slug: input.slug });
  await insertVersion(
    ctx,
    { id, project_id: projectId, name: input.name, slug: input.slug },
    input.schema,
  );
  return id;
}

const listForms = implement(contracts.listForms, {
  scope: "handler",
  handler: (ctx, input) =>
    idPage<z.input<typeof FormRow>>(
      ctx.tx,
      input,
      contracts.listForms.name,
      sql`${formColumns} FROM forms`,
      orgOrProject(input.project_id, ctx),
    ),
});

const getForm = implement(contracts.getForm, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "read");
    const current_version = form.current_version_id
      ? await loadFormVersion(ctx.tx, form.current_version_id)
      : null;
    const used_by = (await usesOf(ctx, form)).map(({ process, use }) => ({
      process_id: process.id,
      project_id: process.project_id,
      name: process.name,
      slug: process.slug,
      use,
    }));
    return { form, current_version, used_by };
  },
});

const listFormVersions = implement(contracts.listFormVersions, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "read");
    const from = sql`${versionColumns} FROM form_versions`;
    return idPage<z.input<typeof FormVersionRow>>(
      ctx.tx,
      input,
      contracts.listFormVersions.name,
      from,
      sql`form_id = ${form.id}`,
    );
  },
});

const createForm = implement(contracts.createForm, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    ctx.permissions.requireOn(projectId, "definitions");
    const id = await insertForm(ctx, { projectId, name: input.name, slug: input.slug });
    const current_version = input.schema
      ? await insertVersion(
          ctx,
          { id, project_id: projectId, name: input.name, slug: input.slug },
          input.schema,
        )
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
  const taking = takingProcesses(form);
  // Held until the version commits, as a process's save holds what it names (review S1), so an
  // archive of one waits for this save and then counts it.
  await tx.execute(
    sql`SELECT id FROM attributes WHERE archived_at IS NULL AND object_id IN (${taking}) ORDER BY id FOR SHARE`,
  );
  const objects = await rows<{
    name: string;
    attributes: Record<string, { name: string; type: string }> | null;
  }>(
    tx,
    sql`SELECT o.name, (SELECT json_object_agg(a.slug, json_build_object('name', a.name, 'type', a.type)) FROM attributes a WHERE a.object_id = o.id) AS attributes
          FROM objects o
         WHERE o.id IN (${taking})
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

/**
 * Refuses a version that would leave a step of a process taking the form in skipped on every case
 * or asking no one (wave 7, authoring review S6): each open process whose current version names the
 * form's slug as its intake, where the form is the one that slug finds, verified with the form's
 * current fields and then with these; a `never-applies` or `unsatisfiable` finding only these give
 * is refused, naming the process and, through the finding, the step.
 */
async function refuseSkippedSteps(tx: Tx, form: z.input<typeof FormRow>, schema: FormSchema) {
  const taking = await rows<{
    name: string;
    project_id: string;
    object_id: string;
    process_id: string;
    definition: ProcessDefinition;
  }>(
    tx,
    sql`SELECT p.name, p.project_id, p.object_id, p.id AS process_id, v.definition
          FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.archived_at IS NULL AND v.definition->>'intake' = ${form.slug}
           AND ${form.project_id ? sql`p.project_id = ${form.project_id}` : sql`NOT EXISTS (SELECT 1 FROM forms f WHERE f.slug = ${form.slug} AND f.project_id = p.project_id)`}
         ORDER BY p.name, p.id`,
  );
  const skips = (report: { findings: { code: string; level: string; message: string }[] }) =>
    report.findings.filter(
      (f) => f.level === "blocking" && (f.code === "never-applies" || f.code === "unsatisfiable"),
    );
  for (const p of taking) {
    const references = await resolveReferences(tx, {
      projectId: p.project_id,
      objectId: p.object_id,
      processId: p.process_id,
    });
    const before = new Set(skips(verify(p.definition, references)).map((f) => f.message));
    const fields = schema.fields.map(({ slug, label, type, attribute }) => ({
      slug,
      label,
      type,
      ...(attribute ? { attribute } : {}),
    }));
    const after = skips(
      verify(p.definition, {
        ...references,
        formFields: [
          ...(references.formFields ?? []).filter((f) => f.slug !== form.slug),
          { slug: form.slug, name: form.name, fields },
        ],
      }),
    ).find((f) => !before.has(f.message));
    if (after) throw refused(refusals.formSkipsStep(p.name, after.message));
  }
}

const saveFormVersion = implement(contracts.saveFormVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    await mayDefine(ctx, form.project_id);
    await refuseMissingAttributes(ctx.tx, form, input.schema);
    await refuseSkippedSteps(ctx.tx, form, input.schema);
    const saved = await insertVersion(ctx, form, input.schema, {
      base: input.base_version_id,
      ...(input.restored_from_version_id ? { restored: input.restored_from_version_id } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    });
    // The saver's draft of this version is saved, so it is no longer kept (AU-11).
    await clearVersionDraft(ctx, { form_id: form.id });
    return saved;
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
    return insertFormResponse(ctx, input.project_id, version.id, values);
  },
});

/** A response to a Form version, as `submit-form` and a Case's intake store it. Answers the row. */
export function insertFormResponse(
  ctx: OperationContext,
  projectId: string,
  formVersionId: string,
  values: Record<string, unknown>,
  /** Where a value came from when the person took it from a file (wave 7), by field slug. */
  sources?: Record<
    string,
    { check_run_id: string; check_id: string; sha256: string | null; document: string }
  >,
) {
  const kept = sources && Object.keys(sources).length ? jsonb(sources) : null;
  return exactlyOne<z.input<typeof FormResponseRow>>(
    ctx.tx,
    sql`INSERT INTO form_responses (id, organization_id, project_id, form_version_id, values, value_sources, channel, submitted_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${projectId}, ${formVersionId}, ${jsonb(values)}, ${kept}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})
        RETURNING ${responseColumns}`,
    "form response",
  );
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

/** A form as its lifecycle writes take it: one the caller may define in, its project open. */
async function definableForm(ctx: OperationContext, formId: string) {
  const form = await loadForm(ctx.tx, formId);
  await mayDefine(ctx, form.project_id);
  return form;
}

/**
 * The open processes a form serves now, each whose current version takes it in or asks for it,
 * with how: what archiving it is refused over, and its page's Used by (AU-10).
 */
const usesOf = async (
  ctx: OperationContext,
  form: { slug: string; project_id: string | null },
): Promise<{ process: CurrentDefinition; use: "intake" | "asked" }[]> =>
  (await currentDefinitions(ctx, "form", form)).flatMap(
    (process): { process: CurrentDefinition; use: "intake" | "asked" }[] => {
      const d = process.definition;
      if (d.intake === form.slug) return [{ process, use: "intake" }];
      return (d.forms ?? []).some((f) => f.form === form.slug) ||
        d.requirements.some((r) => r.requires?.forms?.includes(form.slug))
        ? [{ process, use: "asked" }]
        : [];
    },
  );

/** The processes a form serves now, by name. */
const usersOf = async (ctx: OperationContext, form: z.input<typeof FormRow>) =>
  (await usesOf(ctx, form)).map((u) => u.process.name);

const renameForm = implement(contracts.renameForm, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await definableForm(ctx, input.form_id);
    await renameDefinition(ctx, "form", form, input.name);
    return loadForm(ctx.tx, form.id);
  },
});

const archiveForm = implement(contracts.archiveForm, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await definableForm(ctx, input.form_id);
    await lockDefinitionRow(ctx, "form", form.id);
    const users = await usersOf(ctx, form);
    if (users.length) throw refused(refusals.formInUse(form.name, users));
    await archiveDefinition(ctx, "form", form, true);
    return loadForm(ctx.tx, form.id);
  },
});

const restoreForm = implement(contracts.restoreForm, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await definableForm(ctx, input.form_id);
    await archiveDefinition(ctx, "form", form, false);
    return loadForm(ctx.tx, form.id);
  },
});

/** A version of the form by its id, or not found. */
async function versionOf(tx: Tx, formId: string, versionId: string) {
  const version = await one<{ schema: FormSchema }>(
    tx,
    sql`SELECT schema FROM form_versions WHERE id = ${versionId} AND form_id = ${formId}`,
  );
  if (!version) throw notFound("That form version was not found.");
  return version.schema;
}

const compareFormVersions = implement(contracts.compareFormVersions, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "read");
    const from = await versionOf(ctx.tx, form.id, input.from_version_id);
    const to = await versionOf(ctx.tx, form.id, input.to_version_id);
    return { changes: formChanges(from, to, await attributeNames(ctx.tx, form)) };
  },
});

const checkForm = implement(contracts.checkForm, {
  scope: "handler",
  async handler(ctx, input) {
    const form = await loadForm(ctx.tx, input.form_id);
    ctx.permissions.requireOn(form.project_id, "definitions");
    const base = input.base_version_id ?? null;
    if (base) await versionOf(ctx.tx, form.id, base);
    return { changes: await changesFrom(ctx.tx, form, base, input.schema) };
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
  renameForm,
  archiveForm,
  restoreForm,
  compareFormVersions,
  checkForm,
];
