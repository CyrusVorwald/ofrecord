import { uuidv7 } from "@ofrecord/db/ids";
import {
  definitionChanges,
  definitionChangesByPart,
  definitionSentences,
  fallbackAsked,
  offeredOutcomes,
  refusals,
  restoredSentence,
  separationTurnedOff,
  startsWith,
  unavailableSentence,
  verify,
  watchStopped,
} from "@ofrecord/engine";
import type {
  AttributeRow,
  ProcessDefinition,
  ProcessListItem,
  ProcessRow,
  ProcessVersionListItem,
  ProcessVersionRow,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { pluralOf } from "@ofrecord/schemas/plural";
import { MAX_SLUG_LENGTH } from "@ofrecord/schemas/slug";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { roleHolders } from "../cases/eligibility.ts";
import { type SettingChange, settingsOf, verifiedChecks } from "../checks/accuracy.ts";
import type { Figures } from "../checks/score.ts";
import { archiveDefinition, lockNamed, renameDefinition } from "../definitions/lifecycle.ts";
import { ensureDocumentType } from "../documents/operations.ts";
import { invalid, notFound, refused, slugTaken } from "../errors.ts";
import { definitionChanged } from "../events.ts";
import { ensureForm, findIntakeForm, loadFormVersion, makeForm } from "../forms/index.ts";
import { limitEngineReads } from "../limiter.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { ensureRole } from "../organization/writes.ts";
import { idKey, pagedRows, pagedRowsBy } from "../pagination.ts";
import { asSystem, ensureCheckActor, holdersOf } from "../permissions.ts";
import { ensurePolicy } from "../policies/index.ts";
import {
  attributeRowColumns,
  ensureObject,
  insertAttribute,
  makeObject,
  type ObjectSeed,
} from "../records/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, lockTx, visibleProject } from "../sql.ts";
import { type Template, templates } from "../templates/index.ts";
import { clearVersionDraft } from "../unsent/index.ts";
import { refuseStaleBase, restoredFrom } from "../versions.ts";
import { getProcessHealth } from "./health.ts";
import { lockAttributes, namedEmails, resolveReferences, retiredParts } from "./references.ts";
import { replayProcess, tryProcess } from "./try.ts";

/** Processes (docs/api-surface.md, Processes and Cases; docs/process-definition.md, Verification and Versioning). */
const processColumns = sql`processes.id, processes.project_id, object_id, name, slug, current_version_id, archived_at, archived_by_actor_id, processes.created_at, updated_at`;
const versionColumns = sql`id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, source, restored_from_version_id, reason, created_by_actor_id AS saved_by_actor_id, created_at`;

/**
 * A Process a case can start under: one with a current version, not archived (wave 7, AU-4).
 * `list-processes` filters by it, so the list never offers what `start-case` refuses.
 */
const startable = sql`current_version_id IS NOT NULL AND processes.archived_at IS NULL`;

const processVersions = { table: sql`process_versions`, parentColumn: sql`process_id` };

async function loadProcess(tx: Tx, projectId: string, processId: string) {
  const process = await one<z.input<typeof ProcessRow>>(
    tx,
    sql`SELECT ${processColumns} FROM processes WHERE id = ${processId} AND project_id = ${projectId}`,
  );
  if (!process) throw notFound("That process was not found.");
  return process;
}

/** A Process version, of a Process in `projectId` when named, or not found. */
async function loadProcessVersion(tx: Tx, versionId: string, projectId?: string) {
  const version = await one<z.input<typeof ProcessVersionRow>>(
    tx,
    sql`SELECT ${versionColumns} FROM process_versions WHERE id = ${versionId} ${projectId ? sql`AND project_id = ${projectId}` : sql``}`,
  );
  if (!version) throw notFound("That process version was not found.");
  return version;
}

/**
 * A definition's report, its sentences, and what it changes from `base` (a version id, null for
 * none, undefined for no comparison), against what the Project may refer to now and the parts the
 * Process's earlier versions gave ids the version edited from does not have.
 */
async function check(
  ctx: OperationContext,
  scope: { projectId: string; objectId: string; processId?: string },
  definition: ProcessDefinition,
  base: string | null | undefined,
) {
  const before = base ? (await loadProcessVersion(ctx.tx, base)).definition : null;
  const checks = await verifiedChecks(ctx, scope, definition, before);
  const holders = await roleHolders(ctx.tx, scope.projectId);
  const references = {
    // Only the Members the definition names, the one use verify makes of them (quality service H-12).
    ...(await resolveReferences(ctx.tx, { ...scope, named: namedEmails(definition) })),
    checks: checks.environment,
    ...(scope.processId ? { retiredParts: await retiredParts(ctx.tx, scope.processId, base) } : {}),
    // Who could decide each review and approval, counted against today's members (AU-8).
    roleHolders: {
      asOf: ctx.now,
      byRole: holders,
      starters: await holdersOf(ctx.tx, "project.write", sql`= ${scope.projectId}::uuid`),
    },
  };
  return {
    holders,
    before,
    settingChanges: checks.changes,
    figures: checks.figures,
    report: verify(definition, references),
    startsWith: startsWith(definition, references),
    unavailable: unavailableSentence(references.checks),
    sentences: definitionSentences(definition, references),
    ...changesOf(base === undefined ? undefined : (before as ProcessDefinition | null)),
  };
  /** What saving changes, a sentence each, and the part each is about; none without a base. */
  function changesOf(from: ProcessDefinition | null | undefined) {
    const told = from === undefined ? [] : definitionChangesByPart(from, definition, references);
    return { changes: told.map((c) => c.sentence), changeParts: told.map((c) => c.part) };
  }
}

/**
 * Separation of duties is on unless an Organization owner turns it off (docs/process-definition.md,
 * Separation of duties): a version that lets the person who submitted a case decide a review or
 * approval it did not before is refused to anyone else.
 */
function refuseUnlessOwner(ctx: OperationContext, turnedOff: { name: string }[]): void {
  const first = turnedOff[0];
  if (!first || ctx.permissions.organization.has("org.manage")) return;
  throw refused({
    code: "separation-owner-only",
    message: `Only an organization owner can let the person who submitted a case decide ${first.name}.`,
  });
}

/**
 * Saves version n+1 and moves the pointer under the process's row lock; refuses on blocking
 * findings, and with `base` (null for none), a save after another version, so of two saves one wins.
 */
async function saveVersion(
  ctx: OperationContext,
  process: z.input<typeof ProcessRow>,
  definition: ProcessDefinition,
  source: Record<string, unknown> | null,
  base?: string | null,
  restored?: string,
  reason?: string,
) {
  const parent = { table: sql`processes`, id: process.id, name: process.name };
  const changed = {
    code: "process-changed",
    missing: "That process version was not found.",
    archived: refusals.processArchived(process.name),
  } as const;
  // The Attributes it may name are held until this version commits, taken before the Process, as
  // `archive-attribute` takes the Attribute before the Processes, so neither waits on the other in
  // turn: an archive waits for this save and then counts it, and a save after an archive took the
  // Attribute waits for it and then finds it gone (review S1).
  await lockAttributes(ctx.tx, { objectId: process.object_id, processId: process.id });
  // The process's row names it (review S7): a rename reaches the next version and its findings.
  const named = { ...definition, name: process.name };
  const restoredNumber = await restoredFrom(
    ctx.tx,
    process.id,
    processVersions,
    restored,
    changed.missing,
  );
  const { current, next: versionNumber } = await refuseStaleBase(
    ctx.tx,
    parent,
    processVersions,
    base,
    changed,
  );
  // Each form and policy it names, locked, so none is archived while it is verified (review S1).
  await lockNamed(ctx, process.project_id, named);
  // What it changes from the version it replaces: the base, or the current one read under the lock.
  const checked = await check(
    ctx,
    { projectId: process.project_id, objectId: process.object_id, processId: process.id },
    named,
    base === undefined ? current : base,
  );
  const { before, sentences, report, settingChanges, figures } = checked;
  // A restored version says so first (AU-3), as Attio's "Restored from" does.
  const changes =
    restoredNumber === undefined
      ? checked.changes
      : [restoredSentence(restoredNumber), ...checked.changes];
  if (report.blocking) {
    throw refused(
      {
        code: "blocking-findings",
        message: "The process cannot be saved until its blocking findings are fixed.",
      },
      { report },
    );
  }
  const turnedOff = separationTurnedOff(before, named);
  refuseUnlessOwner(ctx, turnedOff);
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO process_versions (id, organization_id, project_id, process_id, version_number, definition, definition_schema_version, verification_report, sentences, changes, source, restored_from_version_id, reason, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${process.project_id}, ${process.id}, ${versionNumber}, ${jsonb(named)}, ${named.schemaVersion}, ${jsonb(report)}, ${jsonb(sentences)}, ${jsonb(changes)}, ${source ? jsonb(source) : null}, ${restored ?? null}, ${reason || null}, ${ctx.actor.id})`,
  );
  await ctx.tx.execute(
    sql`UPDATE processes SET current_version_id = ${id} WHERE id = ${process.id}`,
  );
  // A version that sets a Check to decide makes the Actor it decides as, granted on its Project (A).
  if (named.requirements.some((r) => r.checks?.some((c) => c.setting === "decide")))
    await ensureCheckActor(ctx.tx, scopeOf(ctx), process.project_id);
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "process_version.saved",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "process_version",
    subjectId: id,
    detail: {
      process_id: process.id,
      version_number: versionNumber,
      ...(reason ? { reason } : {}),
    },
  });
  await auditSettingChanges(ctx, { id, process, versionNumber }, settingChanges, figures);
  for (const r of turnedOff)
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "separation.turned_off",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "process_version",
      subjectId: id,
      detail: { process_id: process.id, version_number: versionNumber, requirement_id: r.id },
    });
  definitionChanged(ctx, "process", process.id, process.project_id, versionNumber);
  return loadProcessVersion(ctx.tx, id);
}

/**
 * `check.setting_changed` for each Check whose setting, threshold, or sample the saved version
 * changes, with the figures its author saw (docs/assisted-submission.md, Scoring).
 */
async function auditSettingChanges(
  ctx: OperationContext,
  saved: { id: string; process: z.input<typeof ProcessRow>; versionNumber: number },
  changes: SettingChange[],
  figures: Record<string, Figures>,
) {
  for (const { check, from } of changes)
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "check.setting_changed",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "process_version",
      subjectId: saved.id,
      detail: {
        process_id: saved.process.id,
        version_number: saved.versionNumber,
        check_id: check.id,
        check_name: check.name,
        from,
        to: settingsOf(check),
        figures: figures[check.id] ?? null,
      },
    });
}

/** Open cases counted as `archive-project` counts them for whoever may save a process, else as read. */
const countAs = <T>(ctx: OperationContext, projectId: string, list: (tx: Tx) => Promise<T>) =>
  ctx.permissions.project(projectId).has("project.definitions.manage")
    ? asSystem(ctx.tx, ctx.session, list)
    : list(ctx.tx);

const listProcesses = implement(contracts.listProcesses, {
  scope: "project",
  handler(ctx, input) {
    return countAs(ctx, input.project_id, (tx) =>
      pagedRows<z.input<typeof ProcessListItem>>(
        tx,
        input,
        contracts.listProcesses.name,
        sql`processes.id`,
        (p) =>
          sql`SELECT ${processColumns}, cv.version_number AS current_version_number, cv.definition->>'intake' AS intake,
                   (SELECT count(*)::int FROM cases c WHERE c.process_id = processes.id AND c.final_state IS NULL) AS open_cases
              FROM processes LEFT JOIN process_versions cv ON cv.id = processes.current_version_id
             WHERE processes.project_id = ${input.project_id} AND ${input.startable ? startable : sql`true`} AND ${p.after} ${p.tail}`,
      ),
    );
  },
});

/**
 * Every Process of the Projects the caller reads, archived ones too, as the Process filter of a
 * list across Projects offers them: one read where one per Project queued the page behind them.
 */
const listOrganizationProcesses = implement(contracts.listOrganizationProcesses, {
  scope: "handler",
  handler(ctx, input) {
    return pagedRows<z.input<typeof contracts.OrganizationProcessItem>>(
      ctx.tx,
      input,
      contracts.listOrganizationProcesses.name,
      sql`processes.id`,
      (p) =>
        sql`SELECT ${processColumns}, cv.definition->>'description' AS description
              FROM processes LEFT JOIN process_versions cv ON cv.id = processes.current_version_id
             WHERE processes.organization_id = ${ctx.session.organizationId}
               AND ${ctx.permissions.projectFilter("project.read", sql`processes.project_id`)}
               AND ${p.after} ${p.tail}`,
    );
  },
});

const getProcess = implement(contracts.getProcess, {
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

const listProcessVersions = implement(contracts.listProcessVersions, {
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

const getProcessVersion = implement(contracts.getProcessVersion, {
  scope: "project",
  handler(ctx, input) {
    return loadProcessVersion(ctx.tx, input.process_version_id, input.project_id);
  },
});

const checkProcess = implement(contracts.checkProcess, {
  scope: "project",
  async handler(ctx, input) {
    limitEngineReads(ctx, "check");
    const process = input.process_id
      ? await loadProcess(ctx.tx, input.project_id, input.process_id)
      : undefined;
    // Its findings speak the process's name as its row holds it (review S7).
    const definition = process ? { ...input.definition, name: process.name } : input.definition;
    const object = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM objects WHERE id = ${input.object_id} AND (project_id IS NULL OR project_id = ${input.project_id})`,
    );
    if (!object) throw notFound("That object was not found.");
    if (input.base_version_id) {
      const version = await loadProcessVersion(ctx.tx, input.base_version_id, input.project_id);
      if (input.process_id && version.process_id !== input.process_id)
        throw notFound("That process version was not found.");
    }
    const {
      report,
      sentences,
      changes,
      changeParts,
      unavailable,
      holders,
      startsWith: start,
    } = await check(
      ctx,
      {
        projectId: input.project_id,
        objectId: input.object_id,
        ...(input.process_id ? { processId: input.process_id } : {}),
      },
      definition,
      input.base_version_id,
    );
    return {
      ...report,
      sentences,
      changes,
      change_parts: changeParts,
      checks_unavailable: unavailable,
      outcomes: offeredOutcomes(definition),
      role_holders: holders,
      starts_with: start ? [...start.slugs] : null,
    };
  },
});

const createProcess = implement(contracts.createProcess, {
  scope: "project",
  async handler(ctx, input) {
    if (input.object_id === undefined) return createWithOwnObject(ctx, input);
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
    return { ...(await loadProcess(ctx.tx, input.project_id, id)), intake_form_slug: null };
  },
});

/**
 * `slug`, else the first of `slug-2`, `slug-3` that no row of `table` the Project can name holds:
 * its own, or the Organization's.
 */
async function freeSlug(
  ctx: OperationContext,
  table: "objects" | "forms",
  projectId: string,
  slug: string,
) {
  const taken = new Set(
    (
      await rows<{ slug: string }>(
        ctx.tx,
        sql`SELECT slug FROM ${sql.raw(table)} WHERE (project_id = ${projectId} OR project_id IS NULL)
              AND (slug = ${slug} OR slug LIKE ${`${slug}-%`})`,
      )
    ).map((r) => r.slug),
  );
  let n = 1;
  let free = slug;
  // The base is cut so the numbered slug stays within the limit a slug may be (review N3).
  while (taken.has(free)) {
    const suffix = `-${++n}`;
    free = `${slug.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
  }
  return free;
}

/**
 * A new process from scratch (wave 7, authoring A6), as Notion and Airtable start a table with its
 * title field: the process, an object of its own named after it with a required Name that names
 * each record, and an intake form whose first version asks for Name, all in one transaction.
 */
async function createWithOwnObject(
  ctx: OperationContext,
  input: { project_id: string; name: string; slug: string },
) {
  const name = { slug: "name", name: "Name", type: "text" as const, required: true };
  const objectId = await makeObject(ctx, input.project_id, {
    name: input.name,
    pluralName: pluralOf(input.name),
    slug: await freeSlug(ctx, "objects", input.project_id, input.slug),
    attributes: [name],
    namedBy: name.slug,
  });
  const formSlug = await freeSlug(ctx, "forms", input.project_id, input.slug);
  await makeForm(ctx, input.project_id, {
    slug: formSlug,
    name: `${input.name} form`,
    schema: {
      schemaVersion: 1,
      fields: [{ slug: "name", label: "Name", type: "text", required: true, attribute: "name" }],
    },
  });
  const id = await insertProcess(ctx, input.project_id, {
    objectId,
    name: input.name,
    slug: input.slug,
  });
  return { ...(await loadProcess(ctx.tx, input.project_id, id)), intake_form_slug: formSlug };
}

const saveProcessVersion = implement(contracts.saveProcessVersion, {
  scope: "project",
  async handler(ctx, input) {
    const process = await loadProcess(ctx.tx, input.project_id, input.process_id);
    const saved = await saveVersion(
      ctx,
      process,
      input.definition,
      input.source ?? null,
      input.base_version_id,
      input.restored_from_version_id,
      input.reason,
    );
    // The saver's draft of this version is saved, so it is no longer kept (AU-11).
    await clearVersionDraft(ctx, { process_id: process.id });
    return saved;
  },
});

/**
 * The templates `enable-template` installs, each with what it installs by name, by code unit, and
 * with a Project named, the Process each installed there: its slug, saved from that template.
 */
const listTemplates = implement(contracts.listTemplates, {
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
          who_reviews: t.whoReviews ?? null,
          asks_fallback: fallbackAsked(t.process.definition).length > 0,
          installs: {
            process: t.process.definition.name,
            object: t.object.name,
            forms: [t.form.name],
            policies: t.policies.map((p) => p.name),
            roles: Object.keys(t.roles),
            document_types: t.documentTypes.map((d) => d.name),
          },
          enabled_process_id: enabled.get(`${t.name}:${t.process.slug}`) ?? null,
          ...templatePreview(t),
        })),
    };
  },
});

const enableTemplate = implement(contracts.enableTemplate, {
  scope: "project",
  async handler(ctx, input) {
    const template = templates[input.template];
    if (!template) throw invalid("There is no template by that name.");
    return installTemplate(ctx, input.project_id, withFallback(template, input.fallback_role));
  },
});

/**
 * What a template's process asks before it is enabled (wave 7, AU-12): each requirement in the
 * engine's sentence, its names from the template itself, and the reviews and approvals a fallback
 * would cover, with the role each asks (authoring A2).
 */
function templatePreview(t: Template) {
  const definition = t.process.definition;
  const asked = new Set(fallbackAsked(definition));
  const sentences = definitionSentences(definition, {
    policies: t.policies,
    attributes: t.object.attributes,
    documentTypes: t.documentTypes,
    formFields: [{ slug: t.form.slug, name: t.form.name, fields: t.form.schema.fields }],
  });
  return {
    requirement_sentences: definition.requirements.map(
      (r) => sentences.requirements[r.id] ?? r.name,
    ),
    fallback_requirements: definition.requirements
      .filter((r) => asked.has(r.id))
      .map((r) => ({
        name: r.name,
        role: "role" in r.assignment ? r.assignment.role : null,
      })),
  };
}

/**
 * The template with `role` as the fallback of each review or approval separation of duties could
 * leave with no one (docs/process-definition.md, Fallback), as the person enabling it named; the
 * template as it is when they named none, which verification then warns of. A requirement the role
 * already decides keeps its warning.
 */
function withFallback(t: Template, role: string | undefined): Template {
  if (!role) return t;
  const definition = t.process.definition;
  const asked = new Set(fallbackAsked(definition));
  return {
    ...t,
    process: {
      ...t.process,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          // A review the role already decides is left as it is: its fallback would add no one.
          asked.has(r.id) && !("role" in r.assignment && r.assignment.role === role)
            ? { ...r, fallback: { role } }
            : r,
        ),
      },
    },
  };
}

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
  if (!inserted) throw slugTaken("process", input.slug, projectId);
  definitionChanged(ctx, "process", inserted.id, projectId);
  return inserted.id;
}

/**
 * A seed reference names a built-in Object by slug, the Organization's own, never a Project's
 * Object that shares its slug (docs/data-model.md, Attribute types): a Project may make its own
 * `party`, and the template's references are to the Party Object every Organization has.
 */
async function resolveSeed(ctx: OperationContext, seed: ObjectSeed) {
  const attributes: ObjectSeed["attributes"] = [];
  for (const { objectSlug, ...a } of seed.attributes) {
    if (objectSlug === undefined) {
      attributes.push(a);
      continue;
    }
    const target = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM objects WHERE slug = ${objectSlug} AND is_builtin AND project_id IS NULL`,
    );
    // The shipped templates name only the Party Object, which every Organization gets at creation
    // and no act deletes or renames, so a miss is a template's bug, not a caller's to fix.
    if (!target) throw new Error(`No object has the slug ${objectSlug}, which a template names.`);
    attributes.push({ ...a, config: { ...a.config, object_id: target.id } });
  }
  return { ...seed, attributes };
}

/**
 * Installs a Template: each part through the module that owns it, reusing a part the Project or
 * the Organization already has, then the Process and its first version.
 */
async function installTemplate(ctx: OperationContext, projectId: string, t: Template) {
  // Installs in one Organization take turns, so each ensure below sees the other's commit.
  await lockTx(ctx.tx, "templates", ctx.session.organizationId);
  // Roles the template names exist as eligibility groups with the permissions it gives them (docs/tenancy-and-authorization.md).
  for (const [name, permissions] of Object.entries(t.roles))
    await ensureRole(ctx.tx, scopeOf(ctx), name, permissions);
  for (const d of t.documentTypes) await ensureDocumentType(ctx, d);
  for (const p of t.policies) await ensurePolicy(ctx, p);
  const objectId = await ensureObject(ctx, projectId, await resolveSeed(ctx, t.object));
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
    const source = { kind: "template", name: t.name };
    const created = await loadProcess(ctx.tx, projectId, id);
    process_version = await saveVersion(ctx, created, t.process.definition, source);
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

/**
 * Where the Project's audit watch starts this process's cases, those who manage the Project are
 * told at once that it starts none while the process is archived (review S4), in the inbox and by
 * email, as the watch tells them a year it could not start.
 */
async function tellWatchManagers(ctx: OperationContext, process: z.input<typeof ProcessRow>) {
  const watch = await one(
    ctx.tx,
    sql`SELECT 1 FROM project_audit_watches WHERE project_id = ${process.project_id} AND process_id = ${process.id} AND starts_cases`,
  );
  if (!watch) return;
  for (const actorId of await holdersOf(
    ctx.tx,
    "project.manage",
    sql`= ${process.project_id}::uuid`,
  ))
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "job_failed",
      key: noticeKey.processArchived(process.id, ctx.now, actorId),
      actorId,
      projectId: process.project_id,
      caseId: null,
      assignmentId: null,
      detail: { said: watchStopped(process.name) },
    });
}

/** A process as its lifecycle writes take it, locked, so a case starting under it waits. */
async function lockedProcess(ctx: OperationContext, projectId: string, processId: string) {
  await loadProcess(ctx.tx, projectId, processId);
  await ctx.tx.execute(sql`SELECT 1 FROM processes WHERE id = ${processId} FOR UPDATE`);
  return loadProcess(ctx.tx, projectId, processId);
}

const renameProcess = implement(contracts.renameProcess, {
  scope: "project",
  async handler(ctx, input) {
    const process = await lockedProcess(ctx, input.project_id, input.process_id);
    await renameDefinition(ctx, "process", process, input.name);
    return loadProcess(ctx.tx, input.project_id, process.id);
  },
});

const archiveProcess = implement(contracts.archiveProcess, {
  scope: "project",
  async handler(ctx, input) {
    // Under the row lock `start-case` shares, so no case starts as the process is archived.
    const process = await lockedProcess(ctx, input.project_id, input.process_id);
    if (!process.archived_at) await tellWatchManagers(ctx, process);
    await archiveDefinition(ctx, "process", process, true);
    return loadProcess(ctx.tx, input.project_id, process.id);
  },
});

const restoreProcess = implement(contracts.restoreProcess, {
  scope: "project",
  async handler(ctx, input) {
    const process = await lockedProcess(ctx, input.project_id, input.process_id);
    // Not while its current version names an archived form or policy (review B1), locked as a save
    // locks them, so neither is archived while it comes back.
    if (process.current_version_id) {
      const { definition } = await loadProcessVersion(ctx.tx, process.current_version_id);
      const archived = await lockNamed(ctx, process.project_id, definition as ProcessDefinition);
      if (archived.length) throw refused(refusals.namesArchived(process.name, archived));
    }
    await archiveDefinition(ctx, "process", process, false);
    return loadProcess(ctx.tx, input.project_id, process.id);
  },
});

/**
 * A copy of a process (wave 7, AU-4), as Attio duplicates a workflow: a new process for the same
 * object, its own attributes copied first so what its rules read still verifies, then its first
 * version the source's current definition under the new name, saved and verified as any version.
 * Part ids are kept: no row keys a part without its case or process, and the copy has no earlier
 * version a decision could carry over from. The case query's `requirement` field is a bare part id,
 * though, so a project-wide count by requirement adds the copy's Legal review to the original's,
 * as two processes from one template already do (review nit; the query keeps it for now).
 */
const duplicateProcess = implement(contracts.duplicateProcess, {
  scope: "project",
  async handler(ctx, input) {
    const source = await loadProcess(ctx.tx, input.project_id, input.process_id);
    if (!source.current_version_id) throw invalid("That process has no version to copy.");
    const current = await loadProcessVersion(ctx.tx, source.current_version_id);
    const id = await insertProcess(ctx, input.project_id, {
      objectId: source.object_id,
      name: input.name,
      slug: input.slug,
    });
    const own = await rows<z.input<typeof AttributeRow>>(
      ctx.tx,
      sql`SELECT ${attributeRowColumns} FROM attributes WHERE process_id = ${source.id} AND archived_at IS NULL ORDER BY id`,
    );
    for (const a of own)
      await insertAttribute(ctx.tx, scopeOf(ctx), input.project_id, {
        process_id: id,
        name: a.name,
        slug: a.slug,
        type: a.type,
        is_required: a.is_required,
        is_unique: a.is_unique,
        is_multi_value: a.is_multi_value,
        config: a.config,
      });
    const copy = await loadProcess(ctx.tx, input.project_id, id);
    await saveVersion(
      ctx,
      copy,
      { ...current.definition, name: input.name },
      {
        kind: "copy",
        process_id: source.id,
        version_number: current.version_number,
      },
    );
    return loadProcess(ctx.tx, input.project_id, id);
  },
});

/**
 * What one version of a process changes from another (wave 7, AU-3), as Snowflake compares with
 * the current version: the engine's change sentences from `from` to `to`, named as now.
 */
const compareProcessVersions = implement(contracts.compareProcessVersions, {
  scope: "project",
  async handler(ctx, input) {
    const process = await loadProcess(ctx.tx, input.project_id, input.process_id);
    const versionOf = async (id: string) => {
      const v = await loadProcessVersion(ctx.tx, id, input.project_id);
      if (v.process_id !== process.id) throw notFound("That process version was not found.");
      return v.definition as ProcessDefinition;
    };
    const from = await versionOf(input.from_version_id);
    const to = await versionOf(input.to_version_id);
    const references = await resolveReferences(
      ctx.tx,
      {
        projectId: process.project_id,
        objectId: process.object_id,
        processId: process.id,
        named: namedEmails(from, to),
      },
      true,
    );
    return { changes: definitionChanges(from, to, references) };
  },
});

export const processOperations = [
  listProcesses,
  listOrganizationProcesses,
  getProcess,
  listProcessVersions,
  getProcessVersion,
  checkProcess,
  createProcess,
  saveProcessVersion,
  listTemplates,
  enableTemplate,
  getProcessHealth,
  renameProcess,
  archiveProcess,
  restoreProcess,
  duplicateProcess,
  compareProcessVersions,
  tryProcess,
  replayProcess,
];
