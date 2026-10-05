import { uuidv7 } from "@ofrecord/db/ids";
import type { AttributeRow, ObjectRow, RecordRow, ValueRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/data";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { afterRecordChange } from "../cases/reevaluate.ts";
import { invalid, invalidFields, notFound } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { pagedRows } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import type { Template } from "../templates/purchase-request.ts";
import {
  type AttributeDef,
  activeAt,
  attributesOfObject,
  readValues,
  recordIssues,
  setValues,
  valuesBySlug,
} from "./values.ts";

/** Data group (docs/api-surface.md, Data): Objects, Attributes, Records, and their values. */

/**
 * Every value a Record and its Cases held (docs/data-model.md, Attribute values), or those of one
 * Case only when `caseId` is given. As of an instant, a value set later is left out and one closed
 * later reads as still active (`active_until` null), since at that instant it was.
 */
interface ValueHistoryInput {
  recordId: string;
  caseId?: string;
  asOf: Date | null;
}

const valueHistoryColumns = (asOf: Date | null) =>
  sql`v.id, v.attribute_id, a.slug AS attribute, v.value, v.ordinal, v.active_from,
      CASE WHEN ${asOf}::timestamptz IS NOT NULL AND v.active_until > ${asOf}::timestamptz THEN NULL ELSE v.active_until END AS active_until,
      v.channel, v.history_id, v.created_by_actor_id, v.case_id`;

const valueHistoryWhere = (input: ValueHistoryInput) => {
  const cases = input.caseId
    ? sql`v.case_id = ${input.caseId}`
    : sql`v.case_id IN (SELECT id FROM cases WHERE record_id = ${input.recordId})`;
  return sql`(v.record_id = ${input.recordId} OR ${cases})
    AND (${input.asOf}::timestamptz IS NULL OR v.active_from <= ${input.asOf}::timestamptz)`;
};

/** The whole value history, ordered by when each value became active, then by id. */
export function recordValueHistory(tx: Tx, input: ValueHistoryInput) {
  return rows<z.input<typeof ValueRow> & { history_sequence: number | null }>(
    tx,
    sql`SELECT ${valueHistoryColumns(input.asOf)}, h.sequence::int AS history_sequence
          FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
          LEFT JOIN case_history h ON h.id = v.history_id
         WHERE ${valueHistoryWhere(input)}
         ORDER BY v.active_from, h.sequence NULLS FIRST, v.id`,
  );
}

const objectColumns = sql`id, project_id, name, plural_name, slug, is_builtin, archived_at, created_at, updated_at`;
export const attributeRowColumns = sql`id, project_id, owner_kind, object_id, process_id, name, slug, type, is_required, is_unique, is_multi_value, is_builtin, default_value, config, archived_at, created_at, updated_at`;
const recordColumns = sql`id, object_id, project_id, archived_at, created_at`;

async function loadObject(ctx: OperationContext, objectId: string) {
  const object = await one<z.input<typeof ObjectRow>>(
    ctx.tx,
    sql`SELECT ${objectColumns} FROM objects WHERE id = ${objectId}`,
  );
  if (!object) throw notFound("That object was not found.");
  return object;
}

async function loadRecord(ctx: OperationContext, recordId: string, lock = sql``) {
  const record = await one<Omit<z.input<typeof RecordRow>, "values">>(
    ctx.tx,
    sql`SELECT ${recordColumns} FROM records WHERE id = ${recordId} ${lock}`,
  );
  if (!record) throw notFound("That record was not found.");
  return record;
}

/** Records with their values, in one read of the values whatever the number of Records. */
const withValues = async (
  ctx: OperationContext,
  records: Omit<z.input<typeof RecordRow>, "values">[],
  at: Date | null,
) => {
  const attributesOf = new Map<string, AttributeDef[]>();
  for (const objectId of new Set(records.map((r) => r.object_id))) {
    attributesOf.set(objectId, await attributesOfObject(ctx.tx, objectId));
  }
  const found = await rows<{ record_id: string; attribute_id: string; value: unknown }>(
    ctx.tx,
    sql`SELECT record_id, attribute_id, value FROM attribute_values
         WHERE record_id = ANY(${uuidArray(records.map((r) => r.id))}) AND ${activeAt(at)}
         ORDER BY record_id, attribute_id, ordinal`,
  );
  return records.map((r) => ({
    ...r,
    values: valuesBySlug(
      attributesOf.get(r.object_id) ?? [],
      found.filter((v) => v.record_id === r.id),
    ),
  }));
};

export const listObjects = implement(contracts.listObjects, {
  scope: "handler",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof ObjectRow>>(
      ctx.tx,
      input,
      contracts.listObjects.name,
      sql`id`,
      (p) => sql`SELECT ${objectColumns} FROM objects
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const listAttributeDefinitions = implement(contracts.listAttributeDefinitions, {
  scope: "handler",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof AttributeRow>>(
      ctx.tx,
      input,
      contracts.listAttributeDefinitions.name,
      sql`id`,
      (p) => sql`SELECT ${attributeRowColumns} FROM attributes
           WHERE (object_id = ${input.object_id ?? null}::uuid OR process_id = ${input.process_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const createObject = implement(contracts.createObject, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    ctx.permissions.requireOn(projectId, "definitions");
    const id = await insertObject(ctx, {
      projectId,
      name: input.name,
      pluralName: input.plural_name,
      slug: input.slug,
    });
    return loadObject(ctx, id);
  },
});

export const updateObject = implement(contracts.updateObject, {
  scope: "handler",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    ctx.permissions.requireOn(object.project_id, "definitions");
    await ctx.tx.execute(
      sql`UPDATE objects SET name = COALESCE(${input.name ?? null}, name), plural_name = COALESCE(${input.plural_name ?? null}, plural_name) WHERE id = ${input.object_id}`,
    );
    return loadObject(ctx, input.object_id);
  },
});

export const createAttribute = implement(contracts.createAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    let projectId: string | null;
    if (input.object_id) {
      projectId = (await loadObject(ctx, input.object_id)).project_id;
      // The reverse of the rule below: no Process on the Object has the slug.
      const clash = await one<{ id: string }>(
        ctx.tx,
        sql`SELECT a.id FROM attributes a JOIN processes p ON p.id = a.process_id
             WHERE p.object_id = ${input.object_id} AND a.slug = ${input.slug}`,
      );
      if (clash)
        throw invalid(`A process on this object already has an attribute named ${input.slug}.`);
    } else {
      const process = await one<{ project_id: string; object_id: string }>(
        ctx.tx,
        sql`SELECT project_id, object_id FROM processes WHERE id = ${input.process_id}`,
      );
      if (!process) throw notFound("That process was not found.");
      projectId = process.project_id;
      // The Case's facts are one slug space: the Object's Attributes plus the Process's.
      const clash = await one<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM attributes WHERE object_id = ${process.object_id} AND slug = ${input.slug}`,
      );
      if (clash) throw invalid(`The object already has an attribute named ${input.slug}.`);
    }
    ctx.permissions.requireOn(projectId, "definitions");
    const id = await insertAttribute(ctx, projectId, input);
    return loadAttributeRow(ctx, id);
  },
});

async function insertObject(
  ctx: OperationContext,
  input: { projectId: string | null; name: string; pluralName: string; slug: string },
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.name}, ${input.pluralName}, ${input.slug}, ${ctx.actor.id})`,
  );
  return id;
}

/** An Attribute of an Object or a Process, in a Project or the Organization. */
async function insertAttribute(
  ctx: OperationContext,
  projectId: string | null,
  input: {
    object_id?: string | undefined;
    process_id?: string | undefined;
    name: string;
    slug: string;
    type: string;
    is_required?: boolean | undefined;
    is_unique?: boolean | undefined;
    is_multi_value?: boolean | undefined;
    default_value?: unknown;
    config?: Record<string, unknown> | undefined;
  },
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO attributes (id, organization_id, project_id, owner_kind, object_id, process_id, name, slug, type, is_required, is_unique, is_multi_value, default_value, config, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.object_id ? "object" : "process"}, ${input.object_id ?? null}, ${input.process_id ?? null},
                ${input.name}, ${input.slug}, ${input.type}, ${input.is_required ?? false}, ${input.is_unique ?? false}, ${input.is_multi_value ?? false},
                ${input.default_value === undefined ? null : jsonb(input.default_value)}, ${jsonb(input.config ?? {})}, ${ctx.actor.id})`,
  );
  return id;
}

/**
 * The Project's Object with a slug, created with its Attributes when the Project has none; an
 * existing Object keeps the Attributes it has. Answers its id.
 */
export async function ensureObject(
  ctx: OperationContext,
  projectId: string,
  object: Template["object"],
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM objects WHERE slug = ${object.slug} AND project_id = ${projectId}`,
  );
  if (existing) return existing.id;
  const id = await insertObject(ctx, { projectId, ...object });
  for (const a of object.attributes) {
    await insertAttribute(ctx, projectId, {
      object_id: id,
      name: a.name,
      slug: a.slug,
      type: a.type,
      is_required: a.required ?? false,
      ...(a.config ? { config: a.config } : {}),
    });
  }
  return id;
}

async function loadAttributeRow(ctx: OperationContext, id: string) {
  const row = await one<z.input<typeof AttributeRow>>(
    ctx.tx,
    sql`SELECT ${attributeRowColumns} FROM attributes WHERE id = ${id}`,
  );
  if (!row) throw notFound("That attribute was not found.");
  return row;
}

export const updateAttribute = implement(contracts.updateAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await loadAttributeRow(ctx, input.attribute_id);
    ctx.permissions.requireOn(row.project_id, "definitions");
    await ctx.tx.execute(
      sql`UPDATE attributes SET
            name = COALESCE(${input.name ?? null}, name),
            is_required = COALESCE(${input.is_required ?? null}, is_required),
            is_unique = COALESCE(${input.is_unique ?? null}, is_unique),
            default_value = CASE WHEN ${input.default_value !== undefined} THEN ${input.default_value === undefined ? null : jsonb(input.default_value)} ELSE default_value END,
            config = COALESCE(${input.config ? jsonb(input.config) : null}, config)
          WHERE id = ${input.attribute_id}`,
    );
    return loadAttributeRow(ctx, input.attribute_id);
  },
});

export const archiveAttribute = implement(contracts.archiveAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await loadAttributeRow(ctx, input.attribute_id);
    ctx.permissions.requireOn(row.project_id, "definitions");
    if (row.is_builtin) throw invalid("A built-in attribute cannot be archived.");
    await ctx.tx.execute(
      sql`UPDATE attributes SET archived_at = ${ctx.now} WHERE id = ${input.attribute_id} AND archived_at IS NULL`,
    );
    return loadAttributeRow(ctx, input.attribute_id);
  },
});

export const listRecords = implement(contracts.listRecords, {
  scope: "handler",
  async handler(ctx, input) {
    const found = await pagedRows<Omit<z.input<typeof RecordRow>, "values">>(
      ctx.tx,
      input,
      contracts.listRecords.name,
      sql`id`,
      (p) => sql`SELECT ${recordColumns} FROM records
           WHERE object_id = ${input.object_id}
             AND (${input.project_id ?? null}::uuid IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
    return { ...found, items: await withValues(ctx, found.items, input.as_of ?? null) };
  },
});

export const getRecordsByIds = implement(contracts.getRecordsByIds, {
  scope: "handler",
  async handler(ctx, input) {
    const items = await rows<Omit<z.input<typeof RecordRow>, "values">>(
      ctx.tx,
      sql`SELECT ${recordColumns} FROM records WHERE id IN (${sql.join(
        input.ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )}) ORDER BY id`,
    );
    return { items: await withValues(ctx, items, input.as_of ?? null) };
  },
});

export const getRecordHistory = implement(contracts.getRecordHistory, {
  scope: "handler",
  async handler(ctx, input) {
    const record = await loadRecord(ctx, input.record_id);
    ctx.permissions.requireOn(record.project_id, "read");
    const at = input.as_of ?? null;
    return pagedRows<z.input<typeof ValueRow>>(
      ctx.tx,
      input,
      contracts.getRecordHistory.name,
      sql`v.id`,
      (p) => sql`SELECT ${valueHistoryColumns(at)}
            FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
           WHERE ${valueHistoryWhere({ recordId: record.id, asOf: at })}
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const createRecord = implement(contracts.createRecord, {
  scope: "handler",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    const projectId = object.project_id ?? input.project_id ?? null;
    if (object.project_id && input.project_id && object.project_id !== input.project_id) {
      throw invalid("The record must be in the object's project.");
    }
    // A Record of an Organization-level Object needs `project.write` held Organization-wide.
    ctx.require("project.write", projectId);
    const attributes = await attributesOfObject(ctx.tx, object.id);
    const issues = recordIssues(attributes, input.values);
    if (issues.length) throw invalidFields(issues);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${object.id}, ${ctx.actor.id})`,
    );
    await setValues(
      ctx.tx,
      { ...scopeOf(ctx), channel: ctx.channel, projectId },
      { record_id: id },
      attributes,
      input.values,
    );
    // Reloaded for the times the database sets.
    const record = await loadRecord(ctx, id);
    return { ...record, values: await readValues(ctx.tx, { record_id: id }, attributes, null) };
  },
});

export const updateRecord = implement(contracts.updateRecord, {
  scope: "handler",
  async handler(ctx, input) {
    // The read takes the Record's lock: values are read then closed then inserted, and the lock
    // serializes writers.
    const record = await loadRecord(ctx, input.record_id, sql`FOR UPDATE`);
    ctx.require("project.write", record.project_id);
    // The values' instant is read once the Record is locked, since a package holds a share lock on
    // it: a change written after a package was read never falls before that package's `as_of`.
    const now = ctx.clock.now();
    const attributes = await attributesOfObject(ctx.tx, record.object_id);
    const { changed, previous } = await setValues(
      ctx.tx,
      { ...scopeOf(ctx), now, channel: ctx.channel, projectId: record.project_id },
      { record_id: record.id },
      attributes,
      input.values,
    );
    if (changed.length) {
      await afterRecordChange(ctx, record.id, previous);
      await emitEvents(ctx.tx, { ...scopeOf(ctx), now }, [
        {
          type: "record.updated",
          subjectId: record.id,
          projectId: record.project_id,
          payload: { record_id: record.id, object_id: record.object_id, attributes: changed },
        },
      ]);
    }
    return {
      ...record,
      values: await readValues(ctx.tx, { record_id: record.id }, attributes, null),
    };
  },
});

export const dataOperations = [
  listObjects,
  listAttributeDefinitions,
  createObject,
  updateObject,
  createAttribute,
  updateAttribute,
  archiveAttribute,
  listRecords,
  getRecordsByIds,
  getRecordHistory,
  createRecord,
  updateRecord,
];
