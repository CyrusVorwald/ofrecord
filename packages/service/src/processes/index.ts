import { uuidv7 } from "@ofrecord/db/ids";
import { byCodeUnit, definitionChanges, definitionSentences, verify } from "@ofrecord/engine";
import type {
  AttributeRow,
  ProcessDefinition,
  ProcessListItem,
  ProcessRow,
  ProcessVersionListItem,
  ProcessVersionRow,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { refuseArchived } from "../cases/load-state.ts";
import { ensureDocumentType } from "../documents/operations.ts";
import { invalid, notFound, refused, slugTaken } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { ensureForm, findIntakeForm, loadFormVersion } from "../forms/index.ts";
import { idKey, pagedRows, pagedRowsBy } from "../pagination.ts";
import { asSystem, ensureRole } from "../permissions.ts";
import { ensurePolicy } from "../policies/index.ts";
import { attributeRowColumns, ensureObject } from "../records/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, visibleProject } from "../sql.ts";
import { type Template, templates } from "../templates/purchase-request.ts";
import { nextVersionNumber } from "../versions.ts";
import { resolveReferences } from "./references.ts";

/** Processes (docs/api-surface.md, Processes and Cases; docs/process-definition.md, Verification and Versioning). */
const processColumns = sql`id, project_id, object_id, name, slug, current_version_id, archived_at, created_at, updated_at`;
const versionColumns = sql`id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, source, created_by_actor_id AS saved_by_actor_id, created_at`;

/**
 * A Process a case can start under: not archived, with a current version. `start-case` finds its
 * Process by it and `list-processes` filters by it, so the list never offers what start refuses.
 */
export const startable = sql`archived_at IS NULL AND current_version_id IS NOT NULL`;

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

/**
 * A definition's report, its sentences, and what it changes from `base` (a version id, null for
 * none, undefined for no comparison), against what the Project may refer to now.
 */
async function check(
  ctx: OperationContext,
  scope: { projectId: string; objectId: string; processId?: string },
  definition: ProcessDefinition,
  base: string | null | undefined,
) {
  const references = await resolveReferences(ctx.tx, scope);
  const before = base ? (await loadProcessVersion(ctx.tx, base)).definition : null;
  return {
    report: verify(definition, references),
    sentences: definitionSentences(definition, references),
    changes:
      base === undefined
        ? []
        : definitionChanges(before as ProcessDefinition | null, definition, references),
  };
}

/** A version of a Process in the Project, or not found. */
async function versionIn(ctx: OperationContext, projectId: string, versionId: string) {
  const version = await one<z.input<typeof ProcessVersionRow>>(
    ctx.tx,
    sql`SELECT ${versionColumns} FROM process_versions WHERE id = ${versionId} AND project_id = ${projectId}`,
  );
  if (!version) throw notFound("That process version was not found.");
  return version;
}

/**
 * Saves version n+1 and moves the pointer under the process's row lock; refuses on blocking
 * findings, and with `base` (null for none), a save after another version, so of two saves one wins.
 */
export async function saveVersion(
  ctx: OperationContext,
  process: z.input<typeof ProcessRow>,
  definition: ProcessDefinition,
  source: Record<string, unknown> | null,
  base?: string | null,
) {
  if (base && (await loadProcessVersion(ctx.tx, base)).process_id !== process.id)
    throw notFound("That process version was not found.");
  const locked = await one<{ id: string | null }>(
    ctx.tx,
    sql`SELECT current_version_id AS id FROM processes WHERE id = ${process.id} FOR UPDATE`,
  );
  if (base !== undefined && locked?.id && locked.id !== base) {
    const current = await loadProcessVersion(ctx.tx, locked.id);
    throw refused({
      code: "process-changed",
      message: `Version ${current.version_number} of ${process.name} was saved after the version you edited. Your changes were not saved.`,
    });
  }
  // What it changes from the version it replaces: the current one, read under the lock.
  const { sentences, report, changes } = await check(
    ctx,
    { projectId: process.project_id, objectId: process.object_id, processId: process.id },
    definition,
    base === undefined ? (locked?.id ?? null) : base,
  );
  if (report.blocking) {
    throw refused(
      {
        code: "blocking-findings",
        message: "The process cannot be saved until its blocking findings are fixed.",
      },
      { report },
    );
  }
  const parent = { table: sql`processes`, id: process.id };
  const versionNumber = await nextVersionNumber(ctx.tx, parent, {
    table: sql`process_versions`,
    parentColumn: sql`process_id`,
  });
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO process_versions (id, organization_id, project_id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, source, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${process.project_id}, ${process.id}, ${versionNumber}, ${jsonb(definition)}, ${definition.schemaVersion}, ${jsonb(report)}, ${jsonb(sentences)}, ${jsonb(changes)}, ${source ? jsonb(source) : null}, ${ctx.actor.id})`,
  );
  await ctx.tx.execute(
    sql`UPDATE processes SET current_version_id = ${id} WHERE id = ${process.id}`,
  );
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
      projectId: process.project_id,
      payload: { process_id: process.id, version_number: versionNumber },
    },
  ]);
  return loadProcessVersion(ctx.tx, id);
}

/** Open cases counted as `archive-project` counts them for whoever may save a process, else as read. */
const countAs = <T>(ctx: OperationContext, projectId: string, list: (tx: Tx) => Promise<T>) =>
  ctx.permissions.project(projectId).has("project.definitions.manage")
    ? asSystem(ctx.tx, ctx.session, list)
    : list(ctx.tx);

export const listProcesses = implement(contracts.listProcesses, {
  scope: "project",
  handler(ctx, input) {
    return countAs(ctx, input.project_id, (tx) =>
      pagedRows<z.input<typeof ProcessListItem>>(
        tx,
        input,
        contracts.listProcesses.name,
        sql`id`,
        (p) =>
          sql`SELECT ${processColumns},
                   (SELECT version_number FROM process_versions v WHERE v.id = processes.current_version_id) AS current_version_number,
                   (SELECT count(*)::int FROM cases c WHERE c.process_id = processes.id AND c.final_state IS NULL) AS open_cases
              FROM processes
             WHERE project_id = ${input.project_id} AND ${input.startable ? startable : sql`true`} AND ${p.after} ${p.tail}`,
      ),
    );
  },
});

export const getProcess = implement(contracts.getProcess, {
  scope: "project",
  async handler(ctx, input) {
    const process = await loadProcess(ctx.tx, input.project_id, input.process_id);
    const current_version = process.current_version_id
      ? await loadProcessVersion(ctx.tx, process.current_version_id)
      : null;
    // What starting a Case asks for (docs/api-surface.md, `start-case`): the intake Form's current
    // version, which `intake_values` answer, and the Object's Attributes, which inline `values` set.
    const form = current_version
      ? await findIntakeForm(ctx.tx, process.project_id, current_version.definition.intake)
      : undefined;
    const intakeVersion = form?.current_version_id
      ? await loadFormVersion(ctx.tx, form.current_version_id)
      : null;
    const object_attributes = await rows<z.input<typeof AttributeRow>>(
      ctx.tx,
      sql`SELECT ${attributeRowColumns} FROM attributes
           WHERE object_id = ${process.object_id} AND archived_at IS NULL
             AND (project_id IS NULL OR project_id = ${process.project_id})
           ORDER BY id`,
    );
    return {
      process,
      current_version,
      intake_form:
        form && intakeVersion
          ? { form_id: form.id, form_version_id: intakeVersion.id, schema: intakeVersion.schema }
          : null,
      object_attributes,
    };
  },
});

export const listProcessVersions = implement(contracts.listProcessVersions, {
  scope: "project",
  async handler(ctx, input) {
    await loadProcess(ctx.tx, input.project_id, input.process_id);
    return countAs(ctx, input.project_id, (tx) =>
      pagedRowsBy<z.input<typeof ProcessVersionListItem>>(
        tx,
        input,
        { name: contracts.listProcessVersions.name, direction: "desc", keys: [idKey(sql`id`)] },
        (p) =>
          sql`SELECT ${versionColumns},
                   (SELECT count(*)::int FROM cases c WHERE c.process_id = process_versions.process_id AND c.process_version_id = process_versions.id AND c.final_state IS NULL) AS open_cases
              FROM process_versions WHERE process_id = ${input.process_id} AND ${p.after} ${p.tail}`,
      ),
    );
  },
});

export const getProcessVersion = implement(contracts.getProcessVersion, {
  scope: "project",
  handler(ctx, input) {
    return versionIn(ctx, input.project_id, input.process_version_id);
  },
});

export const checkProcess = implement(contracts.checkProcess, {
  scope: "project",
  async handler(ctx, input) {
    if (input.process_id) await loadProcess(ctx.tx, input.project_id, input.process_id);
    const object = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM objects WHERE id = ${input.object_id}`,
    );
    if (!object) throw notFound("That object was not found.");
    if (input.base_version_id) {
      const version = await versionIn(ctx, input.project_id, input.base_version_id);
      if (input.process_id && version.process_id !== input.process_id)
        throw notFound("That process version was not found.");
    }
    const { report, sentences, changes } = await check(
      ctx,
      {
        projectId: input.project_id,
        objectId: input.object_id,
        ...(input.process_id ? { processId: input.process_id } : {}),
      },
      input.definition,
      input.base_version_id,
    );
    return { ...report, sentences, changes };
  },
});

export const createProcess = implement(contracts.createProcess, {
  scope: "project",
  async handler(ctx, input) {
    await refuseArchived(ctx.tx, input.project_id, "FOR KEY SHARE");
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

export const saveProcessVersion = implement(contracts.saveProcessVersion, {
  scope: "project",
  async handler(ctx, input) {
    await refuseArchived(ctx.tx, input.project_id, "FOR KEY SHARE");
    const process = await loadProcess(ctx.tx, input.project_id, input.process_id);
    return saveVersion(ctx, process, input.definition, input.source ?? null, input.base_version_id);
  },
});

/**
 * The templates `enable-template` installs, each with what it installs by name, by code unit, and
 * with a Project named, the Process each installed there: its slug, saved from that template.
 */
export const listTemplates = implement(contracts.listTemplates, {
  scope: "organization",
  async handler(ctx, input) {
    const enabled = new Map<string, string>();
    if (input.project_id) {
      const visible = await one(
        ctx.tx,
        sql`SELECT 1 FROM projects WHERE id = ${input.project_id} AND ${visibleProject}`,
      );
      if (!visible) throw notFound("That project was not found.");
      const installed = await rows<{ id: string; slug: string; template: string }>(
        ctx.tx,
        sql`SELECT DISTINCT p.id, p.slug, v.source->>'name' AS template
              FROM processes p JOIN process_versions v ON v.process_id = p.id
             WHERE p.project_id = ${input.project_id} AND v.source->>'kind' = 'template'`,
      );
      for (const p of installed) enabled.set(`${p.template}:${p.slug}`, p.id);
    }
    return {
      items: Object.values(templates)
        .sort((a, b) => byCodeUnit(a.name, b.name))
        .map((t) => ({
          slug: t.name,
          name: t.title,
          description: t.description,
          installs: {
            process: t.process.definition.name,
            object: t.object.name,
            forms: [t.form.name],
            policies: t.policies.map((p) => p.name),
            roles: Object.keys(t.roles),
            document_types: t.documentTypes.map((d) => d.name),
          },
          enabled_process_id: enabled.get(`${t.name}:${t.process.slug}`) ?? null,
        })),
    };
  },
});

export const enableTemplate = implement(contracts.enableTemplate, {
  scope: "project",
  async handler(ctx, input) {
    const template = templates[input.template];
    if (!template) throw invalid("There is no template by that name.");
    // Under the row lock archiving takes, so no process arrives in a project as it is archived.
    await refuseArchived(ctx.tx, input.project_id, "FOR UPDATE");
    return installTemplate(ctx, input.project_id, template);
  },
});

async function insertProcess(
  ctx: OperationContext,
  projectId: string,
  input: { objectId: string; name: string; slug: string },
): Promise<string> {
  const inserted = await one<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO processes (id, organization_id, project_id, object_id, name, slug, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${projectId}, ${input.objectId}, ${input.name}, ${input.slug}, ${ctx.actor.id})
        ON CONFLICT (project_id, slug) DO NOTHING RETURNING id`,
  );
  if (!inserted) throw slugTaken(`Another process in this project has the slug ${input.slug}.`);
  return inserted.id;
}

/**
 * Installs a Template: each part through the module that owns it, reusing a part the Project or
 * the Organization already has, then the Process and its first version.
 */
async function installTemplate(ctx: OperationContext, projectId: string, t: Template) {
  // Installs in one Organization take turns, so each ensure below sees the other's commit.
  await ctx.tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`templates:${ctx.session.organizationId}`}))`,
  );
  // Roles the template names exist as eligibility groups with the permissions it gives them (docs/tenancy-and-authorization.md).
  for (const [name, permissions] of Object.entries(t.roles))
    await ensureRole(ctx.tx, scopeOf(ctx), name, permissions);
  for (const d of t.documentTypes) await ensureDocumentType(ctx, d);
  for (const p of t.policies) await ensurePolicy(ctx, p);
  const objectId = await ensureObject(ctx, projectId, t.object);
  const formId = await ensureForm(ctx, projectId, t.form);
  // Installed means saved from this template, as `list-templates` counts it; another Process with
  // the slug is refused at it below.
  let process = await one<z.input<typeof ProcessRow>>(
    ctx.tx,
    sql`SELECT ${processColumns} FROM processes WHERE slug = ${t.process.slug} AND project_id = ${projectId}
          AND EXISTS (SELECT 1 FROM process_versions v WHERE v.process_id = processes.id AND v.source->>'kind' = 'template' AND v.source->>'name' = ${t.name})`,
  );
  let process_version: z.input<typeof ProcessVersionRow>;
  if (process?.current_version_id) {
    process_version = await loadProcessVersion(ctx.tx, process.current_version_id);
  } else {
    const id = await insertProcess(ctx, projectId, {
      objectId,
      name: t.process.definition.name,
      slug: t.process.slug,
    });
    process_version = await saveVersion(
      ctx,
      await loadProcess(ctx.tx, projectId, id),
      t.process.definition,
      {
        kind: "template",
        name: t.name,
      },
    );
    process = await loadProcess(ctx.tx, projectId, id);
  }
  return {
    template: t.name,
    object_id: process.object_id,
    process,
    process_version,
    form_id: formId,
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
  listTemplates,
  enableTemplate,
];
