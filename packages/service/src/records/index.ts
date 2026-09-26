import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { afterRecordChange } from "../cases/reevaluate.ts";
import { invalid, notFound } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { asOf, nullableProject, slug } from "../inputs.ts";
import { page, pagedRows, pageInput } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributeTypeNames,
  readValues,
  requireValues,
  setValues,
  toLiteral,
} from "./values.ts";

/** Data group (docs/api-surface.md, Data): Objects, Attributes, Records, and their values. */

export const ObjectRow = z.object({
  id: z.string(),
  project_id: z.string().nullable(),
  name: z.string(),
  plural_name: z.string(),
  slug: z.string(),
  is_builtin: z.boolean(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const AttributeRow = z.object({
  id: z.string(),
  project_id: z.string().nullable(),
  owner_kind: z.enum(["object", "process"]),
  object_id: z.string().nullable(),
  process_id: z.string().nullable(),
  name: z.string(),
  slug: z.string(),
  type: z.string(),
  is_required: z.boolean(),
  is_unique: z.boolean(),
  is_multi_value: z.boolean(),
  is_builtin: z.boolean(),
  default_value: z.unknown().nullable(),
  config: z.record(z.string(), z.unknown()),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const RecordRow = z.object({
  id: z.string(),
  object_id: z.string(),
  project_id: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  values: z.record(z.string(), z.unknown()),
});

export const ValueRow = z.object({
  id: z.string(),
  attribute_id: z.string(),
  attribute: z.string(),
  value: z.unknown(),
  ordinal: z.number(),
  active_from: z.string(),
  active_until: z.string().nullable(),
  channel: z.string(),
  history_id: z.string().nullable(),
  created_by_actor_id: z.string(),
  /** Set when a Case on the Record held the value rather than the Record itself. */
  case_id: z.string().nullable(),
});

/**
 * Every value a Record and its Cases held (docs/data-model.md, Attribute values), or those of one
 * Case only when `caseId` is given. As of an instant, a value set later is left out and one closed
 * later reads as still active (`active_until` null), since at that instant it was.
 */
export interface ValueHistoryInput {
  recordId: string;
  caseId?: string;
  asOf: Date | null;
}

export const valueHistoryColumns = (asOf: Date | null) =>
  sql`v.id, v.attribute_id, a.slug AS attribute, v.value, v.ordinal, v.active_from,
      CASE WHEN ${asOf}::timestamptz IS NOT NULL AND v.active_until > ${asOf}::timestamptz THEN NULL ELSE v.active_until END AS active_until,
      v.channel, v.history_id, v.created_by_actor_id, v.case_id`;

export const valueHistoryWhere = (input: ValueHistoryInput) => {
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
const attributeRowColumns = sql`id, project_id, owner_kind, object_id, process_id, name, slug, type, is_required, is_unique, is_multi_value, is_builtin, default_value, config, archived_at, created_at, updated_at`;
const recordColumns = sql`id, object_id, project_id, archived_at, created_at, updated_at`;

async function loadObject(ctx: OperationContext, objectId: string) {
  const object = await one<z.input<typeof ObjectRow>>(
    ctx.tx,
    sql`SELECT ${objectColumns} FROM objects WHERE id = ${objectId}`,
  );
  if (!object) throw notFound("That object was not found.");
  return object;
}

async function loadRecord(ctx: OperationContext, recordId: string) {
  const record = await one<z.input<typeof RecordRow> & { project_id: string | null }>(
    ctx.tx,
    sql`SELECT ${recordColumns} FROM records WHERE id = ${recordId}`,
  );
  if (!record) throw notFound("That record was not found.");
  return record;
}

const withValues = async (
  ctx: OperationContext,
  records: (Omit<z.input<typeof RecordRow>, "values"> & { object_id: string })[],
  at: Date | null,
) => {
  const byObject = new Map<string, AttributeDef[]>();
  const out: z.input<typeof RecordRow>[] = [];
  for (const r of records) {
    let attributes = byObject.get(r.object_id);
    if (!attributes) {
      attributes = await attributesOfObject(ctx.tx, r.object_id);
      byObject.set(r.object_id, attributes);
    }
    out.push({ ...r, values: await readValues(ctx.tx, { record_id: r.id }, attributes, at) });
  }
  return out;
};

export const listObjects = defineOperation({
  name: "list-objects",
  group: "data",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/objects",
  input: z.object({ project_id: nullableProject, ...pageInput }),
  output: page(ObjectRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The objects the caller can see: organization-level ones and those of a project.",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof ObjectRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) => sql`SELECT ${objectColumns} FROM objects
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const listAttributeDefinitions = defineOperation({
  name: "list-attribute-definitions",
  group: "data",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/attributes",
  input: z.object({
    object_id: z.string().optional(),
    process_id: z.string().optional(),
    ...pageInput,
  }),
  output: page(AttributeRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The attributes of an object or a process.",
  async handler(ctx, input) {
    if (!input.object_id && !input.process_id) throw invalid("Name an object or a process.");
    return pagedRows<z.input<typeof AttributeRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) => sql`SELECT ${attributeRowColumns} FROM attributes
           WHERE (${input.object_id ?? null}::uuid IS NULL OR object_id = ${input.object_id ?? null}::uuid)
             AND (${input.process_id ?? null}::uuid IS NULL OR process_id = ${input.process_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const createObject = defineOperation({
  name: "create-object",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/objects",
  input: z.object({
    project_id: nullableProject,
    name: z.string().min(1),
    plural_name: z.string().min(1),
    slug,
  }),
  output: ObjectRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the object {name}.",
  phase: 1,
  description: "Creates an object, organization-level or in a project.",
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

export const updateObject = defineOperation({
  name: "update-object",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "PATCH",
  path: "/objects/{object_id}",
  input: z.object({
    object_id: z.string(),
    name: z.string().min(1).optional(),
    plural_name: z.string().min(1).optional(),
  }),
  output: ObjectRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Rename the object.",
  phase: 1,
  description: "Renames an object.",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    ctx.permissions.requireOn(object.project_id, "definitions");
    await ctx.tx.execute(
      sql`UPDATE objects SET name = COALESCE(${input.name ?? null}, name), plural_name = COALESCE(${input.plural_name ?? null}, plural_name) WHERE id = ${input.object_id}`,
    );
    return loadObject(ctx, input.object_id);
  },
});

const attributeBody = {
  name: z.string().min(1),
  slug,
  type: z.enum(attributeTypeNames),
  is_required: z.boolean().optional(),
  is_unique: z.boolean().optional(),
  is_multi_value: z.boolean().optional(),
  default_value: z.unknown().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
};

export const createAttribute = defineOperation({
  name: "create-attribute",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/attributes",
  input: z.object({
    object_id: z.string().optional(),
    process_id: z.string().optional(),
    ...attributeBody,
  }),
  output: AttributeRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Add the attribute {name}.",
  phase: 1,
  description: "Adds an attribute to an object or a process.",
  async handler(ctx, input) {
    if ((input.object_id === undefined) === (input.process_id === undefined)) {
      throw invalid("Name an object or a process, not both.");
    }
    let projectId: string | null;
    if (input.object_id) {
      projectId = (await loadObject(ctx, input.object_id)).project_id;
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
    const id = await insertAttribute(ctx, projectId, {
      ...(input.object_id ? { objectId: input.object_id } : {}),
      ...(input.process_id ? { processId: input.process_id } : {}),
      ...input,
    });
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
    objectId?: string;
    processId?: string;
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
        VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.objectId ? "object" : "process"}, ${input.objectId ?? null}, ${input.processId ?? null},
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
  object: {
    name: string;
    pluralName: string;
    slug: string;
    attributes: {
      slug: string;
      name: string;
      type: string;
      required?: boolean;
      config?: Record<string, unknown>;
    }[];
  },
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM objects WHERE slug = ${object.slug} AND project_id = ${projectId}`,
  );
  if (existing) return existing.id;
  const id = await insertObject(ctx, { projectId, ...object });
  for (const a of object.attributes) {
    await insertAttribute(ctx, projectId, {
      objectId: id,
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

export const updateAttribute = defineOperation({
  name: "update-attribute",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "PATCH",
  path: "/attributes/{attribute_id}",
  input: z.object({
    attribute_id: z.string(),
    name: z.string().min(1).optional(),
    is_required: z.boolean().optional(),
    is_unique: z.boolean().optional(),
    default_value: z.unknown().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Change the attribute.",
  phase: 1,
  description:
    "Changes an attribute's name, requiredness, uniqueness, default, or options. Turning uniqueness on fails while duplicates exist.",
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

export const archiveAttribute = defineOperation({
  name: "archive-attribute",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/attributes/{attribute_id}/archive",
  input: z.object({ attribute_id: z.string() }),
  output: AttributeRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Archive the attribute. Its values stay readable.",
  destructive: true,
  phase: 1,
  description: "Archives an attribute; built-in attributes cannot be archived.",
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

export const listRecords = defineOperation({
  name: "list-records",
  group: "data",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/records",
  input: z.object({
    object_id: z.string(),
    project_id: nullableProject,
    as_of: asOf,
    ...pageInput,
  }),
  output: page(RecordRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The records of an object with their current values, or their values as of a time.",
  async handler(ctx, input) {
    const found = await pagedRows<Omit<z.input<typeof RecordRow>, "values">>(
      ctx.tx,
      input,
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

export const getRecordsByIds = defineOperation({
  name: "get-records-by-ids",
  group: "data",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "POST",
  path: "/records/by-ids",
  input: z.object({ ids: z.array(z.string()).min(1).max(200), as_of: asOf }),
  output: z.object({ items: z.array(RecordRow) }),
  permissions: ["project.read"],
  phase: 1,
  description: "Records by id, with their values; ids the caller cannot see are left out.",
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

export const getRecordHistory = defineOperation({
  name: "get-record-history",
  group: "data",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/records/{record_id}/history",
  input: z.object({ record_id: z.string(), as_of: asOf, ...pageInput }),
  output: page(ValueRow),
  permissions: ["project.read"],
  phase: 1,
  description:
    "Every value a record and its cases have held, with the interval each was active. As of a time, a value closed later reads as still active.",
  async handler(ctx, input) {
    const record = await loadRecord(ctx, input.record_id);
    ctx.permissions.requireOn(record.project_id, "read");
    const at = input.as_of ?? null;
    return pagedRows<z.input<typeof ValueRow>>(
      ctx.tx,
      input,
      sql`v.id`,
      (p) => sql`SELECT ${valueHistoryColumns(at)}
            FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
           WHERE ${valueHistoryWhere({ recordId: record.id, asOf: at })}
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const createRecord = defineOperation({
  name: "create-record",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/records",
  input: z.object({
    object_id: z.string(),
    project_id: nullableProject,
    values: z.record(z.string(), z.unknown()).default({}),
  }),
  output: RecordRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Create the record.",
  phase: 1,
  description: "Creates a record of an object with its first values.",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    const projectId = object.project_id ?? input.project_id ?? null;
    if (object.project_id && input.project_id && object.project_id !== input.project_id) {
      throw invalid("The record must be in the object's project.");
    }
    // A Record of an Organization-level Object needs `project.write` held Organization-wide.
    ctx.require("project.write", projectId);
    const attributes = await attributesOfObject(ctx.tx, object.id);
    requireValues(attributes, input.values);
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
    const [row] = await withValues(ctx, [await loadRecord(ctx, id)], null);
    return row as z.input<typeof RecordRow>;
  },
});

export const updateRecord = defineOperation({
  name: "update-record",
  group: "data",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "PATCH",
  path: "/records/{record_id}",
  input: z.object({ record_id: z.string(), values: z.record(z.string(), z.unknown()) }),
  output: RecordRow,
  permissions: ["project.write"],
  confirmation: "Change the record's values. Earlier values are kept.",
  phase: 1,
  description:
    "Sets values on a record; every earlier value stays in its history. Open cases about the record are re-evaluated.",
  async handler(ctx, input) {
    const record = await loadRecord(ctx, input.record_id);
    ctx.require("project.write", record.project_id);
    // Values are read then closed then inserted; the Record's lock serializes writers.
    await ctx.tx.execute(sql`SELECT id FROM records WHERE id = ${record.id} FOR UPDATE`);
    // The values' instant is read once the Record is locked, since a package holds a share lock on
    // it: a change written after a package was read never falls before that package's `as_of`.
    const now = ctx.clock.now();
    const attributes = await attributesOfObject(ctx.tx, record.object_id);
    const before = await readValues(ctx.tx, { record_id: record.id }, attributes, null);
    const { changed } = await setValues(
      ctx.tx,
      { ...scopeOf(ctx), now, channel: ctx.channel, projectId: record.project_id },
      { record_id: record.id },
      attributes,
      input.values,
    );
    if (changed.length) {
      const previous = Object.fromEntries(
        changed.map((slug) => {
          const a = attributes.find((x) => x.slug === slug) as AttributeDef;
          return [slug, toLiteral(a, before[slug] ?? null)];
        }),
      );
      await afterRecordChange(ctx, record.id, previous);
      await emitEvents(ctx.tx, { ...scopeOf(ctx), now }, [
        {
          type: "record.updated",
          subjectId: record.id,
          payload: { record_id: record.id, object_id: record.object_id, attributes: changed },
        },
      ]);
    }
    const [row] = await withValues(ctx, [record], null);
    return row as z.input<typeof RecordRow>;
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
