import { uuidv7 } from "@ofrecord/db/ids";
import { verify } from "@ofrecord/engine";
import { ProcessDefinition, VerificationReport } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { builtinRoles } from "../bootstrap.ts";
import { ensureDocumentType } from "../documents/operations.ts";
import { invalid, notFound, ServiceError } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { ensureForm } from "../forms/index.ts";
import { slug } from "../inputs.ts";
import { page, pagedRows, pageInput } from "../pagination.ts";
import { ensureRole } from "../permissions.ts";
import { ensurePolicy } from "../policies/index.ts";
import { ensureObject } from "../records/index.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { type Template, templates } from "../templates/purchase-request.ts";
import { nextVersionNumber, setCurrentVersion } from "../versions.ts";
import { resolveReferences } from "./references.ts";

/** Processes (docs/api-surface.md, Processes and Cases; docs/process-definition.md, Verification and Versioning). */
export const ProcessRow = z.object({
  id: z.string(),
  project_id: z.string(),
  object_id: z.string(),
  name: z.string(),
  slug: z.string(),
  current_version_id: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const ProcessVersionRow = z.object({
  id: z.string(),
  process_id: z.string(),
  version_number: z.number(),
  definition: ProcessDefinition,
  definition_schema_version: z.number(),
  verification_report: VerificationReport,
  source: z.record(z.string(), z.unknown()).nullable(),
  saved_by_actor_id: z.string(),
  created_at: z.string(),
});

const processColumns = sql`id, project_id, object_id, name, slug, current_version_id, archived_at, created_at, updated_at`;
const versionColumns = sql`id, process_id, version_number, definition, definition_schema_version, verification_report, source, saved_by_actor_id, created_at`;

export async function loadProcess(tx: Tx, projectId: string, processId: string) {
  const process = await one<z.input<typeof ProcessRow>>(
    tx,
    sql`SELECT ${processColumns} FROM processes WHERE id = ${processId} AND project_id = ${projectId}`,
  );
  if (!process) throw notFound("That process was not found.");
  return process;
}

export async function loadProcessVersion(tx: Tx, versionId: string) {
  const version = await one<z.input<typeof ProcessVersionRow>>(
    tx,
    sql`SELECT ${versionColumns} FROM process_versions WHERE id = ${versionId}`,
  );
  if (!version) throw notFound("That process version was not found.");
  return version;
}

async function verifyFor(
  ctx: OperationContext,
  scope: { projectId: string; objectId: string; processId?: string },
  definition: ProcessDefinition,
) {
  const references = await resolveReferences(ctx.tx, scope);
  return verify(definition, references);
}

/** Saves version n+1 and moves the pointer; refuses on blocking findings. */
export async function saveVersion(
  ctx: OperationContext,
  process: z.input<typeof ProcessRow>,
  definition: ProcessDefinition,
  source: Record<string, unknown> | null,
) {
  const report = await verifyFor(
    ctx,
    { projectId: process.project_id, objectId: process.object_id, processId: process.id },
    definition,
  );
  if (report.blocking) {
    throw new ServiceError(
      "refused",
      "The process cannot be saved until its blocking findings are fixed.",
      {
        refusal: {
          code: "blocking-findings",
          message: "The process cannot be saved until its blocking findings are fixed.",
        },
        report,
      },
    );
  }
  const parent = { table: sql`processes`, id: process.id };
  const versionNumber = await nextVersionNumber(ctx.tx, parent, {
    table: sql`process_versions`,
    parentColumn: sql`process_id`,
  });
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO process_versions (id, organization_id, project_id, process_id, version_number, definition, definition_schema_version, verification_report, source, saved_by_actor_id, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${process.project_id}, ${process.id}, ${versionNumber}, ${jsonb(definition)}, ${definition.schemaVersion}, ${jsonb(report)}, ${source ? jsonb(source) : null}, ${ctx.actor.id}, ${ctx.actor.id})`,
  );
  await setCurrentVersion(ctx.tx, parent, id);
  const scope = scopeOf(ctx);
  await audit(ctx.tx, scope, {
    kind: "process_version.saved",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "process_version",
    subjectId: id,
    detail: { process_id: process.id, version_number: versionNumber },
  });
  await emitEvents(ctx.tx, scope, [
    {
      type: "process_version.saved",
      subjectId: id,
      payload: { process_id: process.id, version_number: versionNumber },
    },
  ]);
  return loadProcessVersion(ctx.tx, id);
}

export const listProcesses = defineOperation({
  name: "list-processes",
  group: "processes",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes",
  input: z.object({ project_id: z.string(), ...pageInput }),
  output: page(ProcessRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The processes of a project.",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof ProcessRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) =>
        sql`SELECT ${processColumns} FROM processes WHERE project_id = ${input.project_id} AND ${p.after} ${p.tail}`,
    );
  },
});

export const getProcess = defineOperation({
  name: "get-process",
  group: "processes",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}",
  input: z.object({ project_id: z.string(), process_id: z.string() }),
  output: z.object({ process: ProcessRow, current_version: ProcessVersionRow.nullable() }),
  permissions: ["project.read"],
  phase: 1,
  description: "One process with its current version and that version's verification report.",
  async handler(ctx, input) {
    const process = await loadProcess(ctx.tx, input.project_id, input.process_id);
    const current_version = process.current_version_id
      ? await loadProcessVersion(ctx.tx, process.current_version_id)
      : null;
    return { process, current_version };
  },
});

export const listProcessVersions = defineOperation({
  name: "list-process-versions",
  group: "processes",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}/versions",
  input: z.object({ project_id: z.string(), process_id: z.string(), ...pageInput }),
  output: page(ProcessVersionRow),
  permissions: ["project.read"],
  phase: 1,
  description: "Every version a process has had.",
  async handler(ctx, input) {
    await loadProcess(ctx.tx, input.project_id, input.process_id);
    return pagedRows<z.input<typeof ProcessVersionRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) =>
        sql`SELECT ${versionColumns} FROM process_versions WHERE process_id = ${input.process_id} AND ${p.after} ${p.tail}`,
    );
  },
});

export const getProcessVersion = defineOperation({
  name: "get-process-version",
  group: "processes",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/process-versions/{process_version_id}",
  input: z.object({ project_id: z.string(), process_version_id: z.string() }),
  output: ProcessVersionRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One process version.",
  async handler(ctx, input) {
    const version = await loadProcessVersion(ctx.tx, input.process_version_id);
    const process = await one<{ project_id: string }>(
      ctx.tx,
      sql`SELECT project_id FROM processes WHERE id = ${version.process_id}`,
    );
    if (process?.project_id !== input.project_id)
      throw notFound("That process version was not found.");
    return version;
  },
});

export const checkProcess = defineOperation({
  name: "check-process",
  group: "processes",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/process-check",
  input: z.object({
    project_id: z.string(),
    object_id: z.string(),
    process_id: z.string().optional(),
    definition: ProcessDefinition,
  }),
  output: VerificationReport,
  permissions: ["project.definitions.manage"],
  phase: 1,
  description: "Checks a process definition and reports its findings; nothing is saved.",
  async handler(ctx, input) {
    if (input.process_id) await loadProcess(ctx.tx, input.project_id, input.process_id);
    const object = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM objects WHERE id = ${input.object_id}`,
    );
    if (!object) throw notFound("That object was not found.");
    return verifyFor(
      ctx,
      {
        projectId: input.project_id,
        objectId: input.object_id,
        ...(input.process_id ? { processId: input.process_id } : {}),
      },
      input.definition,
    );
  },
});

export const createProcess = defineOperation({
  name: "create-process",
  group: "processes",
  kind: "write",
  scope: "project",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/processes",
  input: z.object({ project_id: z.string(), object_id: z.string(), name: z.string().min(1), slug }),
  output: ProcessRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the process {name}.",
  phase: 1,
  description: "Creates a process for an object; its definition arrives with its first version.",
  async handler(ctx, input) {
    const object = await one<{ project_id: string | null }>(
      ctx.tx,
      sql`SELECT project_id FROM objects WHERE id = ${input.object_id}`,
    );
    if (!object) throw notFound("That object was not found.");
    if (object.project_id !== null && object.project_id !== input.project_id)
      throw invalid("The object belongs to another project.");
    const id = await insertProcess(ctx, input.project_id, {
      objectId: input.object_id,
      name: input.name,
      slug: input.slug,
    });
    return loadProcess(ctx.tx, input.project_id, id);
  },
});

export const saveProcessVersion = defineOperation({
  name: "save-process-version",
  group: "processes",
  kind: "write",
  scope: "project",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/processes/{process_id}/versions",
  input: z.object({
    project_id: z.string(),
    process_id: z.string(),
    definition: ProcessDefinition,
    source: z.record(z.string(), z.unknown()).nullable().optional(),
  }),
  output: ProcessVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation:
    "Save a new version of the process. Cases in progress stay on their version until migrated.",
  errors: ["blocking-findings"],
  phase: 1,
  description:
    "Verifies and saves a new process version and makes it current; refused while blocking findings remain.",
  async handler(ctx, input) {
    const process = await loadProcess(ctx.tx, input.project_id, input.process_id);
    return saveVersion(ctx, process, input.definition, input.source ?? null);
  },
});

export const enableTemplate = defineOperation({
  name: "enable-template",
  group: "processes",
  kind: "write",
  scope: "project",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/enable-template",
  input: z.object({ project_id: z.string(), template: z.string() }),
  output: z.object({
    template: z.string(),
    object_id: z.string(),
    process: ProcessRow,
    process_version: ProcessVersionRow,
    form_id: z.string(),
    role_ids: z.record(z.string(), z.string()),
    policy_ids: z.record(z.string(), z.string()),
    document_type_slugs: z.array(z.string()),
  }),
  status: 201,
  permissions: ["project.definitions.manage", "org.definitions.manage"],
  confirmation:
    "Install the {template} template: its process, forms, policies, roles, and document types.",
  errors: ["blocking-findings"],
  phase: 1,
  description:
    "Installs a template's process, forms, policies, roles, object, and document types in a project.",
  async handler(ctx, input) {
    const template = templates[input.template];
    if (!template) throw invalid("There is no template by that name.");
    return installTemplate(ctx, input.project_id, template);
  },
});

async function insertProcess(
  ctx: OperationContext,
  projectId: string,
  input: { objectId: string; name: string; slug: string },
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO processes (id, organization_id, project_id, object_id, name, slug, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.objectId}, ${input.name}, ${input.slug}, ${ctx.actor.id})`,
  );
  return id;
}

/**
 * Installs a Template: each part through the module that owns it, reusing a part the Project or
 * the Organization already has, then the Process and its first version.
 */
async function installTemplate(ctx: OperationContext, projectId: string, t: Template) {
  // Roles the template names exist as eligibility groups with Contributor permissions (docs/tenancy-and-authorization.md).
  const role_ids: Record<string, string> = {};
  for (const name of t.roles)
    role_ids[name] = await ensureRole(ctx.tx, scopeOf(ctx), name, builtinRoles.Contributor);
  const document_type_slugs: string[] = [];
  for (const d of t.documentTypes) document_type_slugs.push(await ensureDocumentType(ctx, d));
  const policy_ids: Record<string, string> = {};
  for (const p of t.policies) policy_ids[p.slug] = await ensurePolicy(ctx, p);
  const object = { id: await ensureObject(ctx, projectId, t.object) };
  const form = { id: await ensureForm(ctx, projectId, t.form) };
  let process = await one<z.input<typeof ProcessRow>>(
    ctx.tx,
    sql`SELECT ${processColumns} FROM processes WHERE slug = ${t.process.slug} AND project_id = ${projectId}`,
  );
  if (!process) {
    const id = await insertProcess(ctx, projectId, {
      objectId: object.id,
      name: t.process.name,
      slug: t.process.slug,
    });
    process = await loadProcess(ctx.tx, projectId, id);
  }
  const process_version = process.current_version_id
    ? await loadProcessVersion(ctx.tx, process.current_version_id)
    : await saveVersion(ctx, process, t.process.definition, { kind: "template", name: t.name });
  process = await loadProcess(ctx.tx, projectId, process.id);
  return {
    template: t.name,
    object_id: object.id,
    process,
    process_version,
    form_id: form.id,
    role_ids,
    policy_ids,
    document_type_slugs,
  };
}

export const processOperations = [
  listProcesses,
  getProcess,
  listProcessVersions,
  getProcessVersion,
  checkProcess,
  createProcess,
  saveProcessVersion,
  enableTemplate,
];
