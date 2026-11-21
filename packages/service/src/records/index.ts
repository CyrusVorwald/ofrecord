import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, type Fact, SOMEONE } from "@ofrecord/engine";
import {
  type AttributeRow,
  type Issue,
  isRowId,
  type ObjectRow,
  type RecordRow,
  type ValueRow,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/data";
import type { AttributeTypeName } from "@ofrecord/schemas/lists";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { nameKeys, naturalKeys, numberKey, recordValueOrder } from "../cases/list-display.ts";
import { caseListItems, listedRowsById } from "../cases/reads.ts";
import {
  databaseCode,
  invalid,
  invalidFields,
  notFound,
  refused,
  ServiceError,
  slugTaken,
} from "../errors.ts";
import { definitionChanged } from "../events.ts";
import {
  rebuildCases,
  rebuildCasesReferencing,
  reevaluateCase,
  reprojectOpenCases,
} from "../jobs/kinds/rebuild-projections.ts";
import { actorNames } from "../members.ts";
import { clientNames } from "../oauth/client-names.ts";
import { idKey, idPage, instantKey, pagedRowsBy, type SortKey } from "../pagination.ts";
import { peopleOf } from "../participants.ts";
import { asSystem } from "../permissions.ts";
import { mayDefine, refuseArchived } from "../projects.ts";
import { builtInWhere, queryCatalog, queryWhere } from "../query/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { containing, jsonb, lockTx, orgOrProject, startingWith, uuidArray } from "../sql.ts";
import { clearNewRecord } from "../unsent/index.ts";
import { archiveRefusal, clearedDefaultRefusal, listAttributeUses } from "./attribute-uses.ts";
import { displayNameOf, mayBeNamed, recordNames } from "./display-name.ts";
import { setManyValues } from "./many-values.ts";
import {
  type AttributeDef,
  attributesOfObject,
  definitionIssues,
  type Exact,
  foreignRecordIssues,
  optionsOf,
  ratingMax,
  readRecordValues,
  readValues,
  recordIssues,
  setValues,
  strayConfig,
  valueTexter,
  withDefaults,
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

/**
 * The whole value history, ordered by when each value became active, then by id: the columns
 * `valueHistoryColumns` selects, so a field the read adds, such as `client_name`, is not typed here.
 */
export function recordValueHistory(tx: Tx, input: ValueHistoryInput) {
  return rows<
    Pick<
      z.input<typeof ValueRow>,
      | "id"
      | "attribute_id"
      | "attribute"
      | "value"
      | "ordinal"
      | "active_from"
      | "active_until"
      | "channel"
      | "history_id"
      | "created_by_actor_id"
      | "case_id"
    > & { history_sequence: number | null }
  >(
    tx,
    sql`SELECT ${valueHistoryColumns(input.asOf)}, h.sequence::int AS history_sequence
          FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
          LEFT JOIN case_history h ON h.id = v.history_id
         WHERE ${valueHistoryWhere(input)}
         ORDER BY v.active_from, h.sequence NULLS FIRST, v.id`,
  );
}

/** The Attribute an Object names its Records by now: its naming in force (`object_namings`, db D-4). */
const namingNow = sql`(SELECT n.attribute_id FROM object_namings n WHERE n.object_id = objects.id AND n.active_until IS NULL) AS title_attribute_id`;
const objectColumns = sql`id, project_id, name, plural_name, slug, is_builtin, ${namingNow}, archived_at, created_at, updated_at`;
export const attributeRowColumns = sql`id, project_id, owner_kind, object_id, process_id, name, slug, type, is_required, is_unique, is_multi_value, is_builtin, default_value, config, archived_at, created_at, updated_at`;
const recordColumns = sql`id, object_id, project_id, archived_at, created_at`;
type RecordColumns = Omit<z.input<typeof RecordRow>, "values" | "title" | "title_slug" | "facts">;
/** Records made by an instant, or every one for none: as of it, a later one did not exist. */
const madeBy = (asOf: Date | undefined) =>
  sql`(${asOf ?? null}::timestamptz IS NULL OR created_at <= ${asOf ?? null}::timestamptz)`;

export async function loadObject(ctx: OperationContext, objectId: string, lock = sql``) {
  const object = await one<z.input<typeof ObjectRow>>(
    ctx.tx,
    sql`SELECT ${objectColumns} FROM objects WHERE id = ${objectId} ${lock}`,
  );
  if (!object) throw notFound("That object was not found.");
  return object;
}

async function loadRecord(ctx: OperationContext, recordId: string, lock = sql``) {
  const record = await one<RecordColumns>(
    ctx.tx,
    sql`SELECT ${recordColumns} FROM records WHERE id = ${recordId} ${lock}`,
  );
  if (!record) throw notFound("That record was not found.");
  return record;
}

/**
 * A Record a write changes, locked: one an import's Undo archived is gone, as every read but its
 * history treats it, so a write answers it as a missing one (wave 7, eow-c C1). Locked first and
 * filtered after, so a write that waited on that Undo reads the archived row and is refused.
 */
async function loadLiveRecord(ctx: OperationContext, recordId: string) {
  const record = await one<RecordColumns>(
    ctx.tx,
    sql`SELECT ${recordColumns} FROM records WHERE id = ${recordId} AND archived_at IS NULL FOR UPDATE`,
  );
  if (!record) throw notFound("That record was not found.");
  return record;
}

/** The Record a single reference value names, or null for any other value. */
const referencedId = (type: string, value: unknown): string | null => {
  if (type !== "record_reference" || Array.isArray(value)) return null;
  const id = (value as { record_id?: unknown } | null)?.record_id;
  return typeof id === "string" ? id : null;
};

/**
 * The Records the caller can read among `ids`, each with its Object's slug, so a reference to it
 * links to its page (wave 7); one they cannot read is left out and stays text.
 */
async function recordLinks(ctx: OperationContext, ids: readonly (string | null)[]) {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (!wanted.length) return new Map<string, string>();
  const found = await rows<{ id: string; slug: string }>(
    ctx.tx,
    sql`SELECT r.id, o.slug FROM records r JOIN objects o ON o.id = r.object_id
         WHERE r.id = ANY(${uuidArray(wanted)}) AND (r.project_id IS NULL OR ${ctx.permissions.projectFilter("project.read", sql`r.project_id`)})`,
  );
  return new Map(found.map((r) => [r.id, r.slug]));
}

/** A value's link to the Record it names, if the caller can read it. */
const linkOf = (links: Map<string, string>, id: string | null) => {
  const slug = id === null ? undefined : links.get(id);
  return id !== null && slug !== undefined ? { record_id: id, object_slug: slug } : null;
};

/** The Attributes of each Object a page of Records is of, read once each. */
async function attributesByObject(
  ctx: OperationContext,
  records: readonly { object_id: string }[],
  /** Read as each was archived at this instant, by its archive periods (re-check minor 1). */
  at: Date | null = null,
) {
  const byObject = new Map<string, AttributeDef[]>();
  for (const { object_id } of records)
    if (!byObject.has(object_id))
      byObject.set(object_id, await attributesOfObject(ctx.tx, object_id, at));
  return byObject;
}

/**
 * Records with their values, now or at `at`, each with its display name and its values as a person
 * reads them (DECISIONS.md, reads made for a caller carry the sentences a page needs), read with
 * one text context, at each Attribute's decimal places but what `exact` keeps exact.
 */
const withValues = async (
  ctx: OperationContext,
  records: RecordColumns[],
  at: Date | null,
  exact?: Exact,
) => {
  const byObject = await attributesByObject(ctx, records, at);
  const read = records.map((r) => ({ ...r, attributes: byObject.get(r.object_id) ?? [] }));
  const values = await readRecordValues(ctx.tx, read, at);
  const textOf = await valueTexter(
    ctx.tx,
    read.flatMap((r, i) => r.attributes.map((a) => ({ type: a.type, value: values[i]?.[a.slug] }))),
    at,
    exact,
  );
  const titles = await recordNames(
    ctx.tx,
    records.map((r) => r.id),
    at,
  );
  return read.map(({ attributes, ...record }, i): z.input<typeof RecordRow> => {
    const held = values[i] ?? {};
    const titled = titles.attribute(record.id);
    return {
      ...record,
      values: held,
      title: titles.text(record.id),
      title_slug: attributes.find((a) => a.id === titled)?.slug ?? null,
      facts: attributes.flatMap((a) => {
        const text = a.archived_at ? "" : textOf(a, held[a.slug]);
        return text ? [{ slug: a.slug, label: a.name, text }] : [];
      }),
    };
  });
};

/**
 * The links a page of Records' reference values carry (wave 7): each value that names one Record
 * the caller can read, by the Record holding it and the Attribute's key. Answered beside the rows,
 * not on them, so a Record's row, which the change feed replicates, keeps its shape.
 */
async function referenceLinks(
  ctx: OperationContext,
  records: readonly { id: string; object_id: string; values: Record<string, unknown> }[],
) {
  const byObject = await attributesByObject(ctx, records);
  const named = records.flatMap((r) =>
    (byObject.get(r.object_id) ?? []).flatMap((a) => {
      const id = a.archived_at ? null : referencedId(a.type, r.values[a.slug]);
      return id ? [{ record: r.id, slug: a.slug, id }] : [];
    }),
  );
  const links = await recordLinks(
    ctx,
    named.map((n) => n.id),
  );
  return named.flatMap((n) => {
    const reference = linkOf(links, n.id);
    return reference ? [{ record_id: n.record, slug: n.slug, reference }] : [];
  });
}

const listObjects = implement(contracts.listObjects, {
  scope: "handler",
  handler: (ctx, input) =>
    idPage<z.input<typeof ObjectRow>>(
      ctx.tx,
      input,
      contracts.listObjects.name,
      sql`${objectColumns} FROM objects`,
      orgOrProject(input.project_id, ctx),
    ),
});

const listAttributeDefinitions = implement(contracts.listAttributeDefinitions, {
  scope: "handler",
  async handler(ctx, input) {
    return idPage<z.input<typeof AttributeRow>>(
      ctx.tx,
      input,
      contracts.listAttributeDefinitions.name,
      sql`${attributeRowColumns} FROM attributes`,
      sql`(object_id = ${input.object_id ?? null}::uuid OR process_id = ${input.process_id ?? null}::uuid)
        AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})`,
    );
  },
});

const createObject = implement(contracts.createObject, {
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

const updateObject = implement(contracts.updateObject, {
  scope: "handler",
  async handler(ctx, input) {
    // Locked in a statement of its own, then read, so two choices of the naming attribute close and
    // open its rows one after the other and the second reads the first's naming (the naming is a
    // subquery on object_namings, which a FOR UPDATE on objects would read from before its wait).
    await ctx.tx.execute(sql`SELECT 1 FROM objects WHERE id = ${input.object_id} FOR UPDATE`);
    const object = await loadObject(ctx, input.object_id);
    await mayDefine(ctx, object.project_id);
    const naming = input.title_attribute_id;
    if (naming) await requireNamingAttribute(ctx, object.id, naming);
    await ctx.tx.execute(
      sql`UPDATE objects SET name = COALESCE(${input.name ?? null}, name), plural_name = COALESCE(${input.plural_name ?? null}, plural_name)
          WHERE id = ${input.object_id}`,
    );
    if (naming !== undefined && naming !== object.title_attribute_id)
      await changeNaming(ctx, object, naming, "chosen");
    definitionChanged(ctx, "object", object.id, object.project_id);
    return loadObject(ctx, input.object_id);
  },
});

/** The Attribute an Object names its Records by: one of its own, text or a record, not archived. */
async function requireNamingAttribute(
  ctx: OperationContext,
  objectId: string,
  attributeId: string,
) {
  const a = await one<{ type: string; archived_at: Date | null; is_multi_value: boolean }>(
    ctx.tx,
    // Shared, so an archive waits for this choice to commit, then finds it (runtime R1-13).
    sql`SELECT type, archived_at, is_multi_value FROM attributes WHERE id = ${attributeId} AND object_id = ${objectId} FOR SHARE`,
  );
  const fail = (message: string) => invalid(message, [{ path: ["title_attribute_id"], message }]);
  if (!a) throw fail("That attribute is not one of this object's.");
  if (a.archived_at) throw fail("That attribute is archived.");
  if (!["text", "record_reference"].includes(a.type) || a.is_multi_value)
    throw fail("Only a text or a record attribute of one value can name each record.");
}

/** The Attribute an Object names its Records by from `now` on: its row in force. */
async function openNaming(
  ctx: OperationContext,
  object: { id: string; project_id: string | null },
  attributeId: string | null,
  now: Date,
) {
  await ctx.tx.execute(
    sql`INSERT INTO object_namings (id, organization_id, project_id, object_id, attribute_id, active_from, created_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${object.project_id}, ${object.id}, ${attributeId}, ${now}, ${now}, ${ctx.actor.id})`,
  );
}

/**
 * Changes which Attribute names an Object's Records (wave 7): the choice in force is closed and the
 * new one opened at this instant (`object_namings`), so a read as of an earlier instant, and an
 * Audit package regenerated for it, still name each Record as it was named then; the application
 * audit log records who changed it, from what to what, and how many cases it retitles. Each case
 * of the Object's Records, every Project's, those the caller cannot read among them, is titled
 * again in a `rebuild-projections` job of its own, under that case's lock, never all in this
 * request's transaction; the job reads the choice as it holds when it runs, so a re-evaluation
 * that read the earlier one is corrected (`retitleCases` holds the Object's row while it titles).
 */
async function changeNaming(
  ctx: OperationContext,
  object: {
    id: string;
    project_id: string | null;
    name: string;
    title_attribute_id: string | null;
  },
  attributeId: string | null,
  why: "chosen" | "archived" | "first" | "restored",
) {
  const now = ctx.clock.now();
  await ctx.tx.execute(
    sql`UPDATE object_namings SET active_until = ${now} WHERE object_id = ${object.id} AND active_until IS NULL`,
  );
  await openNaming(ctx, object, attributeId, now);
  const names = await rows<{ id: string; name: string }>(
    ctx.tx,
    sql`SELECT id, name FROM attributes WHERE id = ANY(${uuidArray([object.title_attribute_id, attributeId].filter((v): v is string => v !== null))})`,
  );
  const nameOf = (id: string | null) => names.find((a) => a.id === id)?.name ?? null;
  const retitled = await asSystem(ctx.tx, ctx.session, (tx, system) =>
    rebuildCases(
      tx,
      { ...scopeOf(ctx), actorId: system.id },
      sql`SELECT c.id FROM cases c JOIN records r ON r.id = c.record_id WHERE r.object_id = ${object.id}`,
    ),
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "object.naming_changed",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "object",
    subjectId: object.id,
    detail: {
      object: object.name,
      from: nameOf(object.title_attribute_id),
      to: nameOf(attributeId),
      why,
      cases_retitled: retitled,
    },
  });
}

const createAttribute = implement(contracts.createAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    const owner = await ownerOf(ctx, input);
    await mayDefine(ctx, owner.projectId);
    // A Case's facts are one slug space: its Object's Attributes and its Process's own.
    await lockTx(ctx.tx, "attributes", owner.objectId);
    const a = {
      ...input,
      process_id: input.process_id ?? null,
      is_unique: input.is_unique ?? false,
      is_multi_value: input.type === "multi_select" || (input.is_multi_value ?? false),
      config: input.config ?? {},
      default_value: input.default_value ?? null,
    };
    const stray = strayConfig(a);
    const issues = stray
      ? [stray]
      : [...definitionIssues(a), ...(await targetIssues(ctx, a, owner.projectId))];
    if (issues.length) throw invalidFields(issues);
    const clash = await one(
      ctx.tx,
      sql`SELECT 1 FROM attributes WHERE slug = ${input.slug}
           AND (object_id = ${owner.objectId} OR process_id IN (SELECT id FROM processes WHERE object_id = ${owner.objectId}))`,
    );
    if (clash)
      throw slugTaken(
        "attribute",
        input.slug,
        owner.projectId,
        input.object_id ? "of this object or its processes" : "of this process or its object",
      );
    const id = await insertAttribute(ctx.tx, scopeOf(ctx), owner.projectId, a);
    definitionChanged(ctx, "attribute", id, owner.projectId);
    if (input.object_id) await nameByFirst(ctx, input.object_id, id);
    return loadAttributeRow(ctx, id);
  },
});

/**
 * The first text or record Attribute an Object gets names its Records, saved as the choice
 * (wave 7, authoring A35), as Notion's and Airtable's tables have a title from the first: only for
 * an Object that names nothing yet, no choice saved and no other text or record Attribute of any
 * kind the rule could name by (authoring review S3), and through `changeNaming`, so the choice in
 * force is closed, each case is titled again, and the audit log says it.
 */
async function nameByFirst(ctx: OperationContext, objectId: string, attributeId: string) {
  // Locked in a statement of its own, so the naming read after it sees a choice the lock waited for.
  await ctx.tx.execute(sql`SELECT 1 FROM objects WHERE id = ${objectId} FOR UPDATE`);
  const object = await one<{
    id: string;
    project_id: string | null;
    name: string;
    title_attribute_id: string | null;
  }>(ctx.tx, sql`SELECT id, project_id, name, ${namingNow} FROM objects WHERE id = ${objectId}`);
  if (!object || object.title_attribute_id) return;
  const fits = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM attributes WHERE id = ${attributeId} AND NOT is_multi_value
         AND type IN ('text', 'record_reference')`,
  );
  const other = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM attributes WHERE object_id = ${objectId} AND id <> ${attributeId}
         AND archived_at IS NULL AND type IN ('text', 'record_reference') LIMIT 1`,
  );
  if (fits && !other) await changeNaming(ctx, object, attributeId, "first");
}

/** Where a new Attribute belongs: its Object's or Process's Project, and the Object either names. */
async function ownerOf(
  ctx: OperationContext,
  input: { object_id?: string | undefined; process_id?: string | undefined },
): Promise<{ projectId: string | null; objectId: string }> {
  if (input.object_id)
    return {
      projectId: (await loadObject(ctx, input.object_id)).project_id,
      objectId: input.object_id,
    };
  const process = await one<{ project_id: string; object_id: string }>(
    ctx.tx,
    sql`SELECT project_id, object_id FROM processes WHERE id = ${input.process_id}`,
  );
  if (!process) throw notFound("That process was not found.");
  return { projectId: process.project_id, objectId: process.object_id };
}

/**
 * A record attribute names its Object when it is made, one of the Attribute's Organization and of
 * its Project or none (docs/data-model.md, Attribute types).
 */
async function targetIssues(
  ctx: OperationContext,
  a: { type: string; config: Record<string, unknown> },
  projectId: string | null,
): Promise<Issue[]> {
  const target = a.config.object_id;
  if (a.type !== "record_reference") return [];
  const found =
    typeof target === "string" &&
    isRowId(target) &&
    (await one(
      ctx.tx,
      sql`SELECT 1 FROM objects WHERE id = ${target} AND organization_id = ${ctx.session.organizationId}
           AND (project_id IS NULL OR project_id = ${projectId})`,
    ));
  return found ? [] : [{ path: ["config", "object_id"], message: "Choose an object." }];
}

async function insertObject(
  ctx: OperationContext,
  input: { projectId: string | null; name: string; pluralName: string; slug: string },
): Promise<string> {
  const inserted = await one<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO objects (id, organization_id, project_id, name, plural_name, slug, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.projectId}, ${input.name}, ${input.pluralName}, ${input.slug}, ${ctx.actor.id})
        ON CONFLICT DO NOTHING RETURNING id`,
  );
  if (!inserted) throw slugTaken("object", input.slug, input.projectId);
  definitionChanged(ctx, "object", inserted.id, input.projectId);
  return inserted.id;
}

/**
 * An Attribute of an Object or a Process, in a Project or the Organization; the caller announces it,
 * since an Organization's own built-in Attributes are written before it has events.
 */
export async function insertAttribute(
  tx: Tx,
  scope: { organizationId: string; actorId: string },
  projectId: string | null,
  input: {
    object_id?: string | undefined;
    process_id?: string | null | undefined;
    name: string;
    slug: string;
    type: string;
    is_required?: boolean | undefined;
    is_unique?: boolean | undefined;
    is_multi_value?: boolean | undefined;
    default_value?: unknown;
    config?: Record<string, unknown> | undefined;
    is_builtin?: boolean;
  },
): Promise<string> {
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO attributes (id, organization_id, project_id, owner_kind, object_id, process_id, name, slug, type, is_required, is_unique, is_multi_value, is_builtin, default_value, config, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${projectId}, ${input.object_id ? "object" : "process"}, ${input.object_id ?? null}, ${input.process_id ?? null},
                ${input.name}, ${input.slug}, ${input.type}, ${input.is_required ?? false}, ${input.is_unique ?? false}, ${input.is_multi_value ?? false},
                ${input.is_builtin ?? false}, ${input.default_value == null ? null : jsonb(input.default_value)}, ${jsonb(input.config ?? {})}, ${scope.actorId})`,
  );
  return id;
}

/** An Object and its Attributes as a Template names them. */
export interface ObjectSeed {
  name: string;
  pluralName: string;
  slug: string;
  attributes: {
    slug: string;
    name: string;
    type: AttributeTypeName;
    required?: boolean;
    config?: Record<string, unknown>;
    /** A record reference's Object by slug, which install resolves to `config.object_id`. */
    objectSlug?: string;
  }[];
  /** The Attribute, by slug, that names each Record, as "Each record is named by" sets it (wave 7, OWN-4). */
  namedBy?: string;
}

/**
 * The Project's Object with a slug, created with its Attributes when the Project has none; an
 * existing Object keeps the Attributes it has. Answers its id.
 */
export async function ensureObject(
  ctx: OperationContext,
  projectId: string,
  object: ObjectSeed,
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM objects WHERE slug = ${object.slug} AND project_id = ${projectId}`,
  );
  if (existing) return existing.id;
  return makeObject(ctx, projectId, object);
}

/**
 * A new Object of the Project with its Attributes, its slug taken or refused as a 409, never an
 * existing one reused: what a process made from scratch owns alone (wave 7, review N2).
 */
export async function makeObject(
  ctx: OperationContext,
  projectId: string,
  object: ObjectSeed,
): Promise<string> {
  // A seed that names a naming attribute it lacks is a bug in the template, refused before anything is written.
  if (object.namedBy && !object.attributes.some((a) => a.slug === object.namedBy))
    throw new Error(`The seed ${object.slug} is named by ${object.namedBy}, which it lacks.`);
  const id = await insertObject(ctx, { projectId, ...object });
  for (const a of object.attributes) {
    const attributeId = await insertAttribute(ctx.tx, scopeOf(ctx), projectId, {
      object_id: id,
      name: a.name,
      slug: a.slug,
      type: a.type,
      is_required: a.required ?? false,
      ...(a.config ? { config: a.config } : {}),
    });
    definitionChanged(ctx, "attribute", attributeId, projectId);
    // A new Object starts named as its seed says, from the instant it exists, so an as-of read agrees.
    if (a.slug === object.namedBy)
      await openNaming(ctx, { id, project_id: projectId }, attributeId, ctx.clock.now());
  }
  return id;
}

async function loadAttributeRow(ctx: OperationContext, id: string, lock = sql``) {
  const row = await one<z.input<typeof AttributeRow>>(
    ctx.tx,
    sql`SELECT ${attributeRowColumns} FROM attributes WHERE id = ${id} ${lock}`,
  );
  if (!row) throw notFound("That attribute was not found.");
  return row;
}

const updateAttribute = implement(contracts.updateAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    // The read takes the row's lock, since the change is written from it.
    const row = await loadAttributeRow(ctx, input.attribute_id, sql`FOR UPDATE`);
    await mayDefine(ctx, row.project_id);
    if (row.is_builtin) throw invalid("A built-in attribute cannot be changed.");
    if (row.archived_at) throw invalid("An archived attribute cannot be changed.");
    const changed = {
      ...row,
      is_unique: input.is_unique ?? row.is_unique,
      config: input.config ?? row.config,
      default_value: input.default_value === undefined ? row.default_value : input.default_value,
    };
    const stray = input.config && strayConfig({ type: row.type, config: input.config });
    const issues = stray
      ? [stray]
      : [...definitionIssues(changed), ...fixedConfig(row, changed.config)];
    if (issues.length) throw invalidFields(issues);
    // A default a step counts on is not cleared silently: the change is refused, saying why.
    if (row.default_value != null && changed.default_value == null) {
      const skipped = await clearedDefaultRefusal(ctx, row);
      if (skipped) throw refused(skipped);
    }
    await ctx.tx
      .execute(
        sql`UPDATE attributes SET
            name = COALESCE(${input.name ?? null}, name),
            is_required = COALESCE(${input.is_required ?? null}, is_required),
            is_unique = ${changed.is_unique},
            default_value = ${changed.default_value == null ? null : jsonb(changed.default_value)},
            config = ${jsonb(changed.config)}
          WHERE id = ${input.attribute_id}`,
      )
      .catch((error: unknown) => {
        if (databaseCode(error) !== "23505") throw error;
        const message = `Records already share a ${row.name}, so it cannot be unique.`;
        throw new ServiceError("conflict", message, { issues: [{ path: ["is_unique"], message }] });
      });
    definitionChanged(ctx, "attribute", row.id, row.project_id);
    return loadAttributeRow(ctx, input.attribute_id);
  },
});

/**
 * What a change may not do to the configuration stored values depend on (docs/data-model.md,
 * Attribute types): move a record's Object or a currency, lower a rating's maximum, or drop an
 * option, by which history labels a value.
 */
function fixedConfig(
  before: { type: string; config: Record<string, unknown> },
  after: Record<string, unknown>,
): Issue[] {
  const kept = new Set(optionsOf(after).map((o) => o.id));
  return [
    ...(["object_id", "currency"] as const)
      .filter((key) => after[key] !== before.config[key])
      .map((key) => ({ path: ["config", key], message: "Set when the attribute is made." })),
    ...(before.type === "rating" && ratingMax(after) < ratingMax(before.config)
      ? [{ path: ["config", "max"], message: "The maximum cannot go down." }]
      : []),
    ...(optionsOf(before.config).some((o) => !kept.has(o.id))
      ? [
          {
            path: ["config", "options"],
            message: "An option cannot be removed. Rename it instead.",
          },
        ]
      : []),
  ];
}

/**
 * An Attribute to archive or restore, locked with its Object, the Object first, the order
 * update-object takes them in, so a choice of it as the naming in flight commits first (runtime
 * R1-13); the row and its instant read after the lock, as every instant an `as_of` read compares
 * is; refused to whoever may not define where it lives.
 */
async function lockedAttribute(ctx: OperationContext, attributeId: string) {
  await ctx.tx.execute(
    sql`SELECT 1 FROM objects WHERE id = (SELECT object_id FROM attributes WHERE id = ${attributeId}) FOR UPDATE`,
  );
  const row = await loadAttributeRow(ctx, attributeId, sql`FOR UPDATE`);
  await mayDefine(ctx, row.project_id);
  return row;
}

const archiveAttribute = implement(contracts.archiveAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await lockedAttribute(ctx, input.attribute_id);
    if (row.is_builtin) throw invalid("A built-in attribute cannot be archived.");
    // Counted in every Project, as the System, so a use where the caller cannot read still holds it.
    const inUse = await archiveRefusal(ctx, row);
    if (inUse) throw refused(inUse);
    // Its period opens at the archive, kept when it is restored, so a read as of an instant in it
    // reads it archived (final review M1).
    const at = ctx.clock.now();
    const archived = await ctx.tx.execute(
      sql`UPDATE attributes SET archived_at = ${at} WHERE id = ${input.attribute_id} AND archived_at IS NULL`,
    );
    if (archived.rowCount)
      await ctx.tx.execute(
        sql`INSERT INTO attribute_archive_periods (id, organization_id, project_id, attribute_id, archived_from, created_by_actor_id)
            VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${row.project_id}, ${row.id}, ${at}, ${ctx.actor.id})`,
      );
    // An archived Attribute names no record: its Object goes back to the rule.
    const named = await one<z.input<typeof ObjectRow>>(
      ctx.tx,
      sql`SELECT ${objectColumns} FROM objects WHERE id IN (
            SELECT object_id FROM object_namings WHERE attribute_id = ${input.attribute_id} AND active_until IS NULL)
          FOR UPDATE`,
    );
    if (named) await changeNaming(ctx, named, null, "archived");
    definitionChanged(ctx, "attribute", row.id, row.project_id);
    await retitleOpenCases(ctx, row);
    return loadAttributeRow(ctx, input.attribute_id);
  },
});

/**
 * A text attribute may title its object's open cases; once it is archived or restored, the
 * projections' repair titles them again, in every project with a process on it, those the caller
 * cannot see among them.
 */
async function retitleOpenCases(
  ctx: OperationContext,
  row: { type: string; object_id: string | null },
) {
  const objectId = row.type === "text" ? row.object_id : null;
  const projects = objectId
    ? await asSystem(ctx.tx, ctx.session, (tx) =>
        rows<{ id: string }>(
          tx,
          sql`SELECT DISTINCT project_id AS id FROM processes WHERE object_id = ${objectId}`,
        ),
      )
    : [];
  if (projects.length)
    await reprojectOpenCases.enqueue(ctx.tx, scopeOf(ctx), {
      project_ids: projects.map((p) => p.id),
    });
}

/**
 * An archived Attribute back (final review S15), as its archive's Undo and the Archived list's
 * Restore send it: its values were kept, so it reads as it did. Where its archive gave its Object's
 * naming back to the rule and nothing was chosen since, it names the Object's Records again, and
 * its Object's open cases are titled again as its archive titled them. Not archived, it is answered
 * as it is, so a second Undo or a retry changes nothing.
 */
const restoreAttribute = implement(contracts.restoreAttribute, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await lockedAttribute(ctx, input.attribute_id);
    if (!row.archived_at) return row;
    await ctx.tx.execute(
      sql`UPDATE attributes SET archived_at = NULL WHERE id = ${input.attribute_id}`,
    );
    // Its period closes now; the archive stays what an earlier instant reads (final review M1).
    await ctx.tx.execute(
      sql`UPDATE attribute_archive_periods SET archived_until = ${ctx.clock.now()}
          WHERE attribute_id = ${row.id} AND archived_until IS NULL`,
    );
    const named = row.object_id
      ? await namedBefore(ctx, row.object_id, row.id, row.archived_at)
      : null;
    definitionChanged(ctx, "attribute", row.id, row.project_id);
    // The cases are titled again once: by the naming given back, which titles every case of the
    // Object's Records, or else by the projections' repair.
    if (named) await changeNaming(ctx, named, row.id, "restored");
    else await retitleOpenCases(ctx, row);
    return loadAttributeRow(ctx, input.attribute_id);
  },
});

/**
 * The Object an Attribute named until its archive gave the naming back to the rule, when nothing
 * was chosen since: the naming in force is the rule's, opened at or after the archive, and the one
 * it followed was the Attribute's. Null otherwise.
 */
async function namedBefore(
  ctx: OperationContext,
  objectId: string,
  attributeId: string,
  archivedAt: string,
) {
  const rule = await one<{ active_from: string; id: string }>(
    ctx.tx,
    sql`SELECT id, active_from FROM object_namings
        WHERE object_id = ${objectId} AND active_until IS NULL AND attribute_id IS NULL
          AND active_from >= ${archivedAt}::timestamptz`,
  );
  if (!rule) return null;
  const before = await one<{ attribute_id: string | null }>(
    ctx.tx,
    sql`SELECT attribute_id FROM object_namings
        WHERE object_id = ${objectId} AND active_until = ${rule.active_from}::timestamptz
          AND id < ${rule.id}
        ORDER BY active_from DESC, id DESC LIMIT 1`,
  );
  if (before?.attribute_id !== attributeId) return null;
  return one<z.input<typeof ObjectRow>>(
    ctx.tx,
    sql`SELECT ${objectColumns} FROM objects WHERE id = ${objectId}`,
  );
}

/**
 * How a search ranks a Record by its display name `title` against `q`, as Linear's pickers do: the
 * name itself (0), then a name that starts with it (1), then one that holds it (2).
 */
const matchRank = (title: SQL, q: string) =>
  sql`(CASE WHEN lower(${title}) = lower(${q}) THEN 0 WHEN ${title} ILIKE ${startingWith(q)} THEN 1 ELSE 2 END)`;
const rankKey = (column: SQL): SortKey => ({
  column,
  cursor: { text: sql`${column}::text` },
  parse: (v) => (/^[012]$/.test(v) ? sql`${Number(v)}::int` : null),
  direction: "asc",
});

/**
 * The Records of an object a list reads, before its filter: in the Project asked for, or any the
 * caller reads, made by the instant asked for, and not archived by then, as an import's Undo
 * archives what it made (wave 7, OR-7).
 */
export const recordListScope = (
  ctx: OperationContext,
  input: { object_id: string; project_id?: string | null | undefined; as_of?: Date | undefined },
) =>
  sql`object_id = ${input.object_id}
        AND (${input.project_id ?? null}::uuid IS NULL OR project_id = ${input.project_id ?? null}::uuid)
        AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")}) AND ${madeBy(input.as_of)}
        AND (archived_at IS NULL OR archived_at > ${input.as_of ?? ctx.now})`;

/**
 * An object's Records in the order they were made, or by one Attribute's value (wave 7), a Record
 * with none last and then made order; with `q`, those whose display name contains it, whatever its
 * case, ranked by `matchRank` first. The display name is read per Record, so the search is a
 * filter over the object's Records, and Postgres's just-in-time compilation, which its cost
 * estimate turns on, adds more time than it saves (DECISIONS.md). The first page counts them all.
 */
const listRecords = implement(contracts.listRecords, {
  scope: "handler",
  handler: (ctx, input) => readRecordList(ctx, input),
});

/**
 * An object's records as `list-records` answers them, and, for a list's export of a selection
 * (wave 7, RL-1), only the records `only` names among those it would answer.
 */
/**
 * What a records list keeps, as SQL over `records` with its title joined: its object's scope, its
 * filter and search, the records picked, and, for an export, none of the projects left out of it.
 */
async function recordListWhere(
  ctx: OperationContext,
  input: z.output<typeof contracts.listRecords.input>,
  only?: readonly string[],
  leftOut?: readonly string[],
) {
  const asOf = input.as_of ?? null;
  const place = { objectId: input.object_id };
  const query = input.filter
    ? (
        await queryWhere(ctx, {
          subject: "records",
          place,
          filters: [{ filter: input.filter, path: ["filter"] }],
          asOf,
        })
      ).where
    : sql`true`;
  const { q } = input;
  // Now, only the Records whose values may name them build their name (`mayBeNamed`); as of an
  // instant, the values then decide, so each Record's is built, as for a term of one letter, which
  // nearly every name holds, so narrowing first only costs (end of wave 7, review S1 and R2-2).
  const searched =
    q === undefined
      ? sql`true`
      : asOf || q.trim().length <= 1
        ? sql`t.title ILIKE ${containing(q)}`
        : sql`records.id IN ${mayBeNamed(containing(q), sql`SELECT ${input.object_id}::uuid`)} AND t.title ILIKE ${containing(q)}`;
  const chosen = only ? sql`records.id = ANY(${uuidArray([...only])})` : sql`true`;
  const kept = leftOut?.length
    ? sql`(records.project_id IS NULL OR NOT records.project_id = ANY(${uuidArray([...leftOut])}))`
    : sql`true`;
  const where = sql`${recordListScope(ctx, input)} AND ${query} AND ${searched} AND ${chosen} AND ${kept}`;
  // The display name, read per Record only where a search or the name's order needs it.
  const named =
    q !== undefined ||
    (input.sort === "attribute" &&
      !!input.sort_attribute &&
      (await namesRecords(ctx, input.object_id, input.sort_attribute)));
  const title = sql`CROSS JOIN LATERAL (SELECT ${named ? displayNameOf(sql`records.id`, asOf) : sql`NULL::text`} AS title) t`;
  return { where, title, named, place, asOf };
}

/**
 * The projects whose records a list holds, an export's to check (review S2): read once when it is
 * asked for, so a project the requester may not export from is left out and named, never failed later.
 */
export async function recordListProjects(
  ctx: OperationContext,
  input: z.output<typeof contracts.listRecords.input>,
  only?: readonly string[],
): Promise<string[]> {
  const { where, title } = await recordListWhere(ctx, input, only);
  const found = await rows<{ project_id: string }>(
    ctx.tx,
    sql`SELECT DISTINCT records.project_id FROM records ${title} WHERE ${where} AND records.project_id IS NOT NULL`,
  );
  return found.map((r) => r.project_id);
}

export async function readRecordList(
  ctx: OperationContext,
  input: z.output<typeof contracts.listRecords.input>,
  only?: readonly string[],
  /** The projects an export leaves out (review S2). */
  leftOut?: readonly string[],
): Promise<z.input<typeof contracts.listRecords.output>> {
  const { where, title, named, place, asOf } = await recordListWhere(ctx, input, only, leftOut);
  const { q } = input;
  if (named) await ctx.tx.execute(sql`SET LOCAL jit = off`);
  const order = await recordOrder(ctx, input, place, asOf);
  const keys = [
    ...(q === undefined ? [] : [rankKey(matchRank(sql`t.title`, q))]),
    ...order,
    // Ties fall back to the order the records were made (N2), whichever way the list runs.
    idKey(sql`records.id`, order.length ? "asc" : input.direction),
  ];
  const name = [
    contracts.listRecords.name,
    q === undefined ? "" : "q",
    input.sort,
    input.sort_attribute ?? "",
    input.direction,
  ].join(":");
  const found = await pagedRowsBy<RecordColumns>(
    ctx.tx,
    input,
    { name, direction: input.direction, keys },
    (p) =>
      sql`SELECT ${recordColumns}${p.keys} FROM records ${title}
           WHERE ${where} AND ${p.after} ${p.tail}`,
  );
  const total =
    input.cursor === undefined
      ? ((
          await one<{ total: number }>(
            ctx.tx,
            sql`SELECT count(*)::int AS total FROM records ${title} WHERE ${where}`,
          )
        )?.total ?? 0)
      : null;
  const items = await withValues(ctx, found.items, asOf);
  return {
    ...found,
    total,
    items,
    links: await referenceLinks(ctx, items),
    ...(input.cases
      ? {
          cases: await casesShown(
            ctx,
            items.map((r) => r.id),
          ),
        }
      : {}),
  };
}

/**
 * Whether Attribute `key` (`attribute:<id>`) names the Object's Records: the one chosen, else the
 * rule's first text or record Attribute, in the order they were made.
 */
async function namesRecords(ctx: OperationContext, objectId: string, key: string) {
  const found = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT COALESCE((SELECT n.attribute_id FROM object_namings n WHERE n.object_id = o.id AND n.active_until IS NULL), (
          SELECT a.id FROM attributes a WHERE a.object_id = o.id AND a.archived_at IS NULL
             AND a.type IN ('text', 'record_reference') ORDER BY a.id LIMIT 1)) AS id
        FROM objects o WHERE o.id = ${objectId}`,
  );
  return !!found?.id && key.toLowerCase() === `attribute:${found.id}`;
}

/** The keys of a records list's own order: by an Attribute, the name for the naming one, or none (as made). */
async function recordOrder(
  ctx: OperationContext,
  input: { sort: string; sort_attribute?: string | undefined; direction: "asc" | "desc" },
  place: { objectId: string },
  asOf: Date | null,
): Promise<SortKey[]> {
  // Last changed (records-lists 5.5): now, the Record's `updated_at`, which a value set or closed
  // moves (`records_touch_changed`); as of an instant, the last value set or closed by then.
  if (input.sort === "updated")
    return [
      instantKey(
        asOf
          ? sql`COALESCE((SELECT max(CASE WHEN v.active_until <= ${asOf} THEN v.active_until ELSE v.active_from END)
                 FROM attribute_values v WHERE v.record_id = records.id AND v.active_from <= ${asOf}), records.created_at)`
          : sql`records.updated_at`,
      ),
    ];
  if (input.sort !== "attribute") return [];
  // By the Attribute that names each Record, the order is the name each shows (S6), whichever
  // value gave it.
  if (input.sort_attribute && (await namesRecords(ctx, place.objectId, input.sort_attribute)))
    return naturalKeys(sql`t.title`);
  return recordValueOrder(
    await queryCatalog(ctx, place),
    input.sort_attribute,
    { at: asOf ?? ctx.now, asOf: asOf !== null },
    input.direction,
  );
}

/**
 * The case a records list shows beside each Record (wave 7): its latest open case the caller can
 * read, else its latest, as the case list's row, and how many more it has. The shown case is picked
 * by its keys alone, then only those cases' rows are read, as `list-record-cases` reads: the
 * summaries' laterals run for the cases shown, not for every case of every Record (quality web-19).
 */
async function casesShown(ctx: OperationContext, recordIds: string[]) {
  if (!recordIds.length) return [];
  const found = await rows<{
    id: string;
    record_id: string;
    project_slug: string;
    of_record: number;
  }>(
    ctx.tx,
    sql`SELECT id, record_id, project_slug, of_record FROM (
          SELECT c.id, c.record_id, pj.slug AS project_slug,
                 row_number() OVER (PARTITION BY c.record_id ORDER BY (c.final_state IS NULL) DESC, c.created_at DESC, c.id DESC)::int AS place,
                 count(*) OVER (PARTITION BY c.record_id)::int AS of_record
            FROM cases c JOIN projects pj ON pj.id = c.project_id
           WHERE c.record_id = ANY(${uuidArray(recordIds)})
             AND ${ctx.permissions.projectFilter("project.read", sql`c.project_id`)}) ranked
        WHERE place = 1`,
  );
  const byId = await listedRowsById(
    ctx,
    found.map((row) => row.id),
  );
  // Paired by id: a row read under the same row-level security as the ids it was picked from.
  const shown = found.flatMap((row) => {
    const listed = byId.get(row.id);
    return listed ? [{ ...row, listed }] : [];
  });
  const listed = await caseListItems(
    ctx,
    shown.map((row) => row.listed),
  );
  return shown.map((row, i) => ({
    record_id: row.record_id,
    case: listed[i] as (typeof listed)[number],
    project_slug: row.project_slug,
    more: row.of_record - 1,
  }));
}

/**
 * Records found by name across a Project (wave 7, `search-records`): those of its objects and of
 * the Organization's that the caller can read, ranked as `list-records` ranks a search, then by
 * name and id, at most `limit`.
 */
/**
 * Records found by name (wave 7): in a Project and the Organization's, as the palette finds them,
 * or in every open Project the caller reads, as the search page does (records-lists RL-10), the
 * best `limit` and how many match.
 */
const searchRecords = implement(contracts.searchRecords, {
  scope: "handler",
  async handler(ctx, input) {
    if (input.project_id) ctx.permissions.requireOn(input.project_id, "read");
    await ctx.tx.execute(sql`SET LOCAL jit = off`);
    const like = containing(input.q);
    // The Objects the search spans: the Project's and the Organization's, or with none named every
    // open Project's the caller reads and the Organization's.
    const objects = sql`SELECT o.id FROM objects o WHERE o.archived_at IS NULL AND (o.project_id IS NULL OR ${
      input.project_id
        ? sql`o.project_id = ${input.project_id}`
        : sql`(${ctx.permissions.projectFilter("project.read", sql`o.project_id`)} AND EXISTS (
            SELECT 1 FROM projects p WHERE p.id = o.project_id AND p.archived_at IS NULL))`
    })`;
    // Only the Records whose values may name them build their name (eow-a's `mayBeNamed`), but for
    // a term of one letter, which nearly every name holds (review S1).
    const narrowed =
      input.q.trim().length <= 1 ? sql`true` : sql`records.id IN ${mayBeNamed(like, objects)}`;
    const where = sql`records.object_id = ANY(ARRAY(${objects})) AND records.archived_at IS NULL
      AND (records.project_id IS NULL OR ${ctx.permissions.projectFilter("project.read", sql`records.project_id`)})
      AND ${narrowed} AND t.title ILIKE ${like}`;
    // The best `limit` and how many match, in one pass, so each name is built once (review S1).
    const found = await rows<{
      id: string;
      title: string;
      object_id: string;
      object_slug: string;
      object_name: string;
      project_id: string | null;
      total: number;
    }>(
      ctx.tx,
      sql`SELECT records.id, t.title, o.id AS object_id, o.slug AS object_slug, o.name AS object_name,
                 records.project_id, count(*) OVER ()::int AS total
            FROM records JOIN objects o ON o.id = records.object_id
            CROSS JOIN LATERAL (SELECT ${displayNameOf(sql`records.id`, null)} AS title) t
           WHERE ${where}
           ORDER BY ${matchRank(sql`t.title`, input.q)}, lower(t.title), records.id
           LIMIT ${input.limit}`,
    );
    return {
      items: found.map(({ total: _all, ...item }) => item),
      total: found[0]?.total ?? 0,
    };
  },
});

/**
 * Records by id with their values, now or as of an instant, those the caller cannot read left out:
 * `get-records-by-ids`, the delta's rows (ADR 0011), and a Draft's current values, whose money is
 * `exact`.
 */
export async function recordsByIds(
  ctx: OperationContext,
  ids: readonly string[],
  asOf?: Date,
  exact?: Exact,
) {
  const items = await rows<RecordColumns>(
    ctx.tx,
    sql`SELECT ${recordColumns} FROM records WHERE id = ANY(${uuidArray([...ids])}) AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
       AND ${madeBy(asOf)} ORDER BY id`,
  );
  return withValues(ctx, items, asOf ?? null, exact);
}

const getRecordsByIds = implement(contracts.getRecordsByIds, {
  scope: "handler",
  async handler(ctx, input) {
    const items = await recordsByIds(ctx, input.ids, input.as_of);
    const links = await referenceLinks(ctx, items);
    // A Party's Record lists the people invited for it now, so not on a read as of an instant (2).
    if (input.as_of) return { items, links };
    const people = await peopleOf(
      ctx,
      items.map((r) => r.id),
    );
    return {
      items: items.map((r) => (people.has(r.id) ? { ...r, people: people.get(r.id) } : r)),
      links,
    };
  },
});

const getRecordHistory = implement(contracts.getRecordHistory, {
  scope: "handler",
  async handler(ctx, input) {
    const record = await loadRecord(ctx, input.record_id);
    ctx.permissions.requireOn(record.project_id, "read");
    const at = input.as_of ?? null;
    // Newest first, as field history answers what changed lately.
    const found = await pagedRowsBy<
      Omit<z.input<typeof ValueRow>, "text" | "import" | "client_name"> & {
        type: string;
        config: Record<string, unknown>;
        import_id: string | null;
        import_file_name: string | null;
      }
    >(
      ctx.tx,
      input,
      { name: contracts.getRecordHistory.name, direction: "desc", keys: [idKey(sql`v.id`)] },
      (
        p,
      ) => sql`SELECT ${valueHistoryColumns(at)}, a.name AS attribute_name, a.type, a.config, c.number AS case_number, c.project_id,
                      j.id AS import_id, j.file_name AS import_file_name
            FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id LEFT JOIN cases c ON c.id = v.case_id
            -- The import whose apply or undo wrote the value (records-lists RL-6), when the reader reads it.
            LEFT JOIN LATERAL (SELECT ij.id, ij.file_name FROM import_jobs ij
                                WHERE v.channel = 'import' AND ij.object_id = ${record.object_id}
                                  AND (ij.applied_at = v.active_from OR ij.undone_at = v.active_from)
                                  AND ij.outcome -> 'rows' @> jsonb_build_array(jsonb_build_object('record_id', v.record_id::text))
                                ORDER BY ij.id LIMIT 1) j ON true
           WHERE ${valueHistoryWhere({ recordId: record.id, asOf: at })}
             AND (${input.attribute ?? null}::text IS NULL OR a.slug = ${input.attribute ?? null})
             AND ${p.after} ${p.tail}`,
    );
    const textOf = await valueTexter(ctx.tx, found.items, at);
    const links = await recordLinks(
      ctx,
      found.items.map((v) => referencedId(v.type, v.value)),
    );
    const clients = await clientNames(
      ctx.tx,
      found.items.map((v) => v.channel),
    );
    return {
      ...found,
      items: found.items.map(({ type, config, import_id, import_file_name, ...v }) => ({
        ...v,
        client_name: clients.get(v.channel) ?? null,
        import: import_id ? { id: import_id, file_name: import_file_name as string } : null,
        text: textOf({ type, config }, v.value),
        reference: linkOf(links, referencedId(type, v.value)),
      })),
    };
  },
});

/**
 * A Record's Cases in every Project the caller reads (docs/api-surface.md, `list-record-cases`),
 * by Project name and then newest first, each row as `list-cases` answers it.
 */
const listRecordCases = implement(contracts.listRecordCases, {
  scope: "handler",
  async handler(ctx, input) {
    ctx.permissions.requireOn((await loadRecord(ctx, input.record_id)).project_id, "read");
    const naming = builtInWhere(ctx, "cases", {
      field: "party",
      op: "any_of",
      value: [input.record_id],
    });
    const where = sql`${naming} AND ${ctx.permissions.projectFilter("project.read", sql`c.project_id`)}`;
    const projects = sql`JOIN projects pj ON pj.id = c.project_id`;
    // The page by its keys alone, then its own cases' rows, as `list-cases` reads: the summaries'
    // laterals run for the page, not for every case of the Record before the limit.
    const paged = await pagedRowsBy<{ id: string }>(
      ctx.tx,
      input,
      {
        name: contracts.listRecordCases.name,
        direction: "desc",
        keys: [...nameKeys(sql`pj.name`, sql`pj.id`), numberKey],
      },
      (p) =>
        sql`SELECT c.id${p.keys} FROM cases c ${projects} WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    const byId = await listedRowsById(
      ctx,
      paged.items.map((row) => row.id),
    );
    const counts =
      input.cursor === undefined
        ? await rows<{ id: string; name: string; slug: string; total: number }>(
            ctx.tx,
            sql`SELECT pj.id, pj.name, pj.slug, count(*)::int AS total FROM cases c ${projects}
                WHERE ${where} GROUP BY pj.id ORDER BY pj.name COLLATE "C", pj.id`,
          )
        : null;
    const rechecks = input.cursor === undefined ? await rechecksOf(ctx, [input.record_id]) : null;
    return {
      next_cursor: paged.next_cursor,
      total: counts ? counts.reduce((sum, g) => sum + g.total, 0) : null,
      rechecks,
      projects: counts,
      items: await caseListItems(
        ctx,
        paged.items.flatMap((row) => byId.get(row.id) ?? []),
      ),
    };
  },
});

/**
 * The open cases a change to the Records `recordIds` re-checks (wave 7), as `afterRecordChange` reaches
 * them: those about it, and those whose Record or own value holds it now. Counted as the System,
 * since the change re-checks them whoever can read them; the count is told only when the caller
 * reads every one of them, so it says nothing of cases the caller cannot see.
 */
async function rechecksOf(ctx: OperationContext, recordIds: readonly string[]) {
  const ids = uuidArray([...recordIds]);
  const open = (tx: Tx, readable: SQL) =>
    one<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM cases c
           WHERE c.final_state IS NULL AND ${readable}
             AND (c.record_id = ANY(${ids}) OR EXISTS (
               SELECT 1 FROM attribute_values v
                WHERE (v.record_id = c.record_id OR v.case_id = c.id) AND v.active_until IS NULL
                  AND v.reference_record_id = ANY(${ids})))`,
    ).then((r) => r?.n ?? 0);
  const all = await asSystem(ctx.tx, ctx.session, (tx) => open(tx, sql`true`));
  const readable = await open(
    ctx.tx,
    ctx.permissions.projectFilter("project.read", sql`c.project_id`),
  );
  return { any: all > 0, count: readable === all ? all : null };
}

const createRecord = implement(contracts.createRecord, {
  scope: "handler",
  async handler(ctx, input) {
    const object = await loadObject(ctx, input.object_id);
    const projectId = object.project_id;
    // A Record of an Organization-level Object needs `project.write` held Organization-wide.
    ctx.require("project.write", projectId);
    await refuseArchived(ctx.tx, projectId);
    const attributes = await attributesOfObject(ctx.tx, object.id);
    const values = withDefaults(attributes, input.values);
    const issues = recordIssues(attributes, values);
    if (issues.length) throw invalidFields(issues);
    const id = uuidv7();
    // Made at the instant its first values hold from, which `as_of` reads compare, read once the
    // Project is held.
    const now = ctx.clock.now();
    await ctx.tx.execute(
      // Its last change is when it was made, on the clock its values are stamped by (5.5).
      sql`INSERT INTO records (id, organization_id, project_id, object_id, created_at, updated_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${object.id}, ${now}, ${now}, ${ctx.actor.id})`,
    );
    await setValues(
      ctx.tx,
      { ...scopeOf(ctx), now, channel: ctx.channel, projectId },
      { record_id: id },
      attributes,
      values,
    );
    // The maker's New record draft on this Object is spent (OR-9).
    await clearNewRecord(ctx, object.id);
    ctx.emit([
      {
        type: "record.created",
        subjectId: id,
        projectId,
        payload: { record_id: id, object_id: object.id },
        at: now,
      },
    ]);
    const [row] = await withValues(ctx, [await loadRecord(ctx, id)], null);
    return row as z.input<typeof RecordRow>;
  },
});

/**
 * After a Record's values change, each of its cases is retitled and, if open, re-evaluated in a job
 * of its own (cases/reevaluate.ts), as a role change repairs its cases (DECISIONS.md): the request,
 * a soft write, holds no Case lock and answers before any case changes. The open cases of the
 * Records that reference it are repaired each in a job, which titles them again. The System reads
 * every case of the Record, those the caller cannot read among them.
 */
export async function afterRecordChange(
  ctx: OperationContext,
  recordId: string,
  previous: Record<string, Fact>,
): Promise<void> {
  await afterRecordsChange(ctx, [{ recordId, previous }]);
}

/** `afterRecordChange` for many Records, in one read of their Cases (records-lists R3-S1). */
export async function afterRecordsChange(
  ctx: OperationContext,
  changes: readonly { recordId: string; previous: Record<string, Fact> }[],
): Promise<void> {
  if (!changes.length) return;
  const previousOf = new Map(changes.map((c) => [c.recordId, c.previous]));
  await asSystem(ctx.tx, ctx.session, async (tx, system) => {
    const cases = await rows<{ id: string; record_id: string }>(
      tx,
      sql`SELECT id, record_id FROM cases WHERE record_id = ANY(${uuidArray([...previousOf.keys()])}) ORDER BY id`,
    );
    await reevaluateCase.enqueueAll(
      tx,
      { ...scopeOf(ctx), actorId: system.id },
      cases.map((c) => ({
        case_id: c.id,
        changed: Object.entries(previousOf.get(c.record_id) ?? {}),
      })),
    );
    await rebuildCasesReferencing(tx, { ...scopeOf(ctx), actorId: system.id }, [
      ...previousOf.keys(),
    ]);
  });
}

/**
 * Who last changed one of a Record's values (eow-c C12): the person of its newest `record.updated`
 * naming it, which a clear writes as a set does, though a clear writes no value row; else the
 * writer of its newest value row. Read as the System, since only their name is said, and only of a
 * value the caller reads.
 */
async function lastChangedBy(ctx: OperationContext, recordId: string, a: AttributeDef) {
  return asSystem(ctx.tx, ctx.session, async (tx) => {
    const changed = await one<{ actor: string }>(
      tx,
      sql`SELECT created_by_actor_id AS actor FROM events
           WHERE type = 'record.updated' AND subject_id = ${recordId} AND payload -> 'attributes' ? ${a.slug}
           ORDER BY sequence DESC LIMIT 1`,
    );
    return (
      changed ??
      (await one<{ actor: string }>(
        tx,
        sql`SELECT created_by_actor_id AS actor FROM attribute_values
             WHERE record_id = ${recordId} AND attribute_id = ${a.id}
             ORDER BY active_from DESC, id DESC LIMIT 1`,
      ))
    );
  });
}

/**
 * Refuses a change whose `expected` values no longer hold (wave 7), as an Undo sends them, and a
 * value changed in place sends what its field opened with: someone changed the value since, and
 * replacing it would erase their change without a word. Answers 409 at the value, naming who:
 * "Sam Lee changed Vendor since. This would replace their change."
 */
async function requireExpected(
  ctx: OperationContext,
  recordId: string,
  attributes: AttributeDef[],
  expected: Record<string, unknown>,
) {
  const now = await readValues(ctx.tx, { record_id: recordId }, attributes, null);
  for (const [slug, value] of Object.entries(expected)) {
    const a = attributes.find((x) => x.slug === slug);
    if (!a || canonical(now[slug] ?? null) === canonical(value ?? null)) continue;
    const by = await lastChangedBy(ctx, recordId, a);
    const name = by
      ? by.actor === ctx.actor.id
        ? "You"
        : ((await actorNames(ctx.tx, [by.actor]))[by.actor] ?? SOMEONE)
      : SOMEONE;
    const message =
      name === "You"
        ? `You changed ${a.name} again since. This would replace that change.`
        : `${name} changed ${a.name} since. This would replace their change.`;
    throw new ServiceError("conflict", message, { issues: [{ path: ["values", slug], message }] });
  }
}

/** A Record's changed values, as the change feed and webhooks hear them. */
const recordUpdated = (record: RecordColumns, changed: string[], at: Date) => ({
  type: "record.updated" as const,
  subjectId: record.id,
  projectId: record.project_id,
  payload: { record_id: record.id, object_id: record.object_id, attributes: changed },
  at,
});

export const updateRecord = implement(contracts.updateRecord, {
  scope: "handler",
  async handler(ctx, input) {
    // The read takes the Record's lock: values are read then closed then inserted, and the lock
    // serializes writers.
    const record = await loadLiveRecord(ctx, input.record_id);
    ctx.require("project.write", record.project_id);
    await refuseArchived(ctx.tx, record.project_id);
    // The values' instant is read once the Record is locked, since a package holds a share lock on
    // it: a change written after a package was read never falls before that package's `as_of`.
    const now = ctx.clock.now();
    const attributes = await attributesOfObject(ctx.tx, record.object_id);
    const issues = recordIssues(attributes, input.values, { partial: true });
    if (issues.length) throw invalidFields(issues);
    if (input.expected) await requireExpected(ctx, record.id, attributes, input.expected);
    const { changed, previous } = await setValues(
      ctx.tx,
      { ...scopeOf(ctx), now, channel: ctx.channel, projectId: record.project_id },
      { record_id: record.id },
      attributes,
      input.values,
    );
    if (changed.length) {
      await afterRecordChange(ctx, record.id, previous);
      ctx.emit([recordUpdated(record, changed, now)]);
    }
    const [row] = await withValues(ctx, [record], null);
    return row as z.input<typeof RecordRow>;
  },
});

/** A record `update-records` leaves as it was, with why. */
type RecordRefusal = { record_id: string; message: string; issues: Issue[] };

/** A check's refusal of one record; any other error, a wait among them, fails the request. */
function refusable(error: unknown): ServiceError {
  if (
    !(error instanceof ServiceError) ||
    error.code === "unavailable" ||
    error.code === "too_many_requests"
  )
    throw error;
  return error;
}

/** One record's refusal as the answer says it. */
const refusalOf = (recordId: string, error: ServiceError): RecordRefusal => ({
  record_id: recordId,
  message: error.message,
  issues: (error.details.issues as Issue[] | undefined) ?? [],
});

/**
 * The refusal a batch that changes nothing answers with, as `update-record` would answer its one
 * record: not found first, then not permitted, then refused (an archived Project), then the rest,
 * so a refusal is never a 200 with nothing done and never runs without a permission decision.
 */
const REFUSAL_ORDER = ["not_found", "not_permitted", "refused"] as const;
export function firstRefusal(errors: readonly ServiceError[]): ServiceError | undefined {
  const rank = (e: ServiceError) => {
    const i = (REFUSAL_ORDER as readonly string[]).indexOf(e.code);
    return i === -1 ? REFUSAL_ORDER.length : i;
  };
  return [...errors].sort((x, y) => rank(x) - rank(y))[0];
}

/** What one request's records share, read once: each Object's Attributes, each Project's check. */
function judgeCache(ctx: OperationContext) {
  const attributes = new Map<string, Promise<AttributeDef[]>>();
  const open = new Map<string, Promise<void>>();
  return {
    attributesOf: (objectId: string) => {
      const read = attributes.get(objectId) ?? attributesOfObject(ctx.tx, objectId);
      attributes.set(objectId, read);
      return read;
    },
    refuseArchived: (projectId: string | null) => {
      const key = projectId ?? "";
      const read = open.get(key) ?? refuseArchived(ctx.tx, projectId);
      open.set(key, read);
      return read;
    },
  };
}

/**
 * Whether one record of an `update-records` may change as asked, checked as `update-record` checks
 * it, before anything is written: the caller may write where it lives, its Project is open, its
 * values pass, each record it names is one the caller sees, and `expected` holds. A unique
 * Attribute is set on one record at a time, since a clash would fail the whole statement.
 */
async function judgeRecordChange(
  ctx: OperationContext,
  cache: ReturnType<typeof judgeCache>,
  record: RecordColumns,
  change: { values: Record<string, unknown>; expected?: Record<string, unknown> | undefined },
  several: boolean,
): Promise<AttributeDef[]> {
  ctx.require("project.write", record.project_id);
  await cache.refuseArchived(record.project_id);
  const attributes = await cache.attributesOf(record.object_id);
  const issues = recordIssues(attributes, change.values, { partial: true });
  if (several)
    for (const a of attributes)
      if (a.is_unique && a.slug in change.values && !issues.some((i) => i.path[1] === a.slug))
        issues.push({
          path: ["values", a.slug],
          message: `${a.name} is unique, so it is changed on one record at a time.`,
        });
  if (!issues.length)
    issues.push(...(await foreignRecordIssues(ctx.tx, attributes, change.values)));
  if (issues.length) throw invalidFields(issues);
  if (change.expected) await requireExpected(ctx, record.id, attributes, change.expected);
  return attributes;
}

type Asked = z.output<typeof contracts.updateRecords.input>["records"][number];

/** The judged records by Project and Object, each group written by one `setManyValues`, in id order. */
function byPlace(judged: readonly { record: RecordColumns; attributes: AttributeDef[] }[]) {
  const groups = new Map<string, (RecordColumns & { attributes: AttributeDef[] })[]>();
  for (const { record, attributes } of judged) {
    const key = `${record.project_id ?? ""}:${record.object_id}`;
    groups.set(key, [...(groups.get(key) ?? []), { ...record, attributes }]);
  }
  return [...groups.values()];
}

/**
 * The records an `update-records` may change, each locked in id order and judged; those it may
 * not, each with why. Nothing is written yet.
 */
async function judgeBatch(ctx: OperationContext, asked: ReadonlyMap<string, Asked>) {
  const found = await rows<RecordColumns>(
    ctx.tx,
    // One an import's Undo archived is not found, as `update-record` answers it (eow-c C1).
    sql`SELECT ${recordColumns} FROM records WHERE id = ANY(${uuidArray([...asked.keys()])})
           AND archived_at IS NULL
         ORDER BY id FOR UPDATE`,
  );
  const errors: [string, ServiceError][] = [...asked.keys()]
    .filter((id) => !found.some((r) => r.id === id))
    .map((id) => [id, notFound("That record was not found.")]);
  const judged: { record: RecordColumns; attributes: AttributeDef[] }[] = [];
  const cache = judgeCache(ctx);
  for (const record of found) {
    try {
      const change = asked.get(record.id) as Asked;
      judged.push({
        record,
        attributes: await judgeRecordChange(ctx, cache, record, change, asked.size > 1),
      });
    } catch (error) {
      errors.push([record.id, refusable(error)]);
    }
  }
  // Nothing may change: the batch is refused as one record would be, every record named with why,
  // so an Undo can say which it left (re-check R2-S2).
  if (!judged.length) {
    const first = firstRefusal(errors.map(([, e]) => e)) as ServiceError;
    throw new ServiceError(first.code, first.message, {
      ...first.details,
      refused_records: errors.map(([id, e]) => refusalOf(id, e)),
    });
  }
  return { judged, refused: errors.map(([id, e]) => refusalOf(id, e)) };
}

/**
 * Several Records changed together (wave 7, records-lists RL-7): each locked, in id order so two
 * such writes never wait on each other, then each judged as `update-record` judges it before any
 * is written, so a refused record leaves the others; their open cases re-evaluated in one
 * `afterRecordsChange`. Each record answers the values it held before (`previous`), which an Undo
 * sends back, and the Attributes the change moved (`changed`). A soft write, server-confirmed: the
 * open cases it re-checks are why. A batch none of whose records may change is refused whole.
 */
const updateRecords = implement(contracts.updateRecords, {
  scope: "handler",
  async handler(ctx, input) {
    const asked = new Map(input.records.map((r) => [r.record_id, r]));
    if (asked.size !== input.records.length)
      throw invalid("Name each record once.", [
        { path: ["records"], message: "Name each record once." },
      ]);
    const { judged, refused } = await judgeBatch(ctx, asked);
    // One instant for the whole change, read once every record is locked.
    const now = ctx.clock.now();
    const changes: { recordId: string; previous: Record<string, Fact> }[] = [];
    const before = new Map<string, Record<string, unknown>>();
    const moved = new Map<string, string[]>();
    // In a few statements a Project and Object, as an import writes (review R2-S1), so the values'
    // trigger stamps each record once, whatever the batch's size.
    for (const group of byPlace(judged)) {
      const { attributes, project_id } = group[0] as RecordColumns & { attributes: AttributeDef[] };
      const current = await readRecordValues(
        ctx.tx,
        group.map((r) => ({ id: r.id, attributes })),
        null,
      );
      const writes = group.map((record, i) => {
        const values = (asked.get(record.id) as Asked).values;
        const held = current[i] ?? {};
        before.set(
          record.id,
          Object.fromEntries(Object.keys(values).map((k) => [k, held[k] ?? null])),
        );
        return { record_id: record.id, values, current: held };
      });
      const written = await setManyValues(
        ctx.tx,
        { ...scopeOf(ctx), now, channel: ctx.channel, projectId: project_id },
        attributes,
        writes,
      );
      group.forEach((record, i) => {
        const { changed, previous } = written[i] ?? { changed: [], previous: {} };
        moved.set(record.id, changed);
        if (!changed.length) return;
        changes.push({ recordId: record.id, previous });
        ctx.emit([recordUpdated(record, changed, now)]);
      });
    }
    await afterRecordsChange(ctx, changes);
    const items = await withValues(
      ctx,
      judged.map((j) => j.record),
      null,
    );
    const rechecks = changes.length
      ? await rechecksOf(
          ctx,
          changes.map((c) => c.recordId),
        )
      : { any: false, count: 0 };
    return {
      items: (items as z.input<typeof RecordRow>[]).map((row) => ({
        ...row,
        previous: before.get(row.id) ?? {},
        changed: moved.get(row.id) ?? [],
      })),
      refused,
      rechecks,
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
  restoreAttribute,
  listAttributeUses,
  listRecords,
  searchRecords,
  getRecordsByIds,
  getRecordHistory,
  listRecordCases,
  createRecord,
  updateRecord,
  updateRecords,
];
