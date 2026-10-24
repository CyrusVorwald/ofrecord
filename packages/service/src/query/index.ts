import { coverageNote } from "@ofrecord/engine";
import {
  ATTRIBUTE_FIELD,
  attributeRef,
  isAnd,
  isCondition,
  isNot,
  isOr,
  isRelative,
  type QueryFilter,
  type QuerySubject,
} from "@ofrecord/schemas/query";
import { filterRefusal } from "@ofrecord/schemas/query-check";
import { type SQL, sql } from "drizzle-orm";
import { invalid } from "../errors.ts";
import { calendarOf } from "../organization/calendar.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { attributeField, type QueryAttribute } from "./attributes.ts";
import { compileFilter, type QueryEnv, type SqlField } from "./compile.ts";
import { subjectFields } from "./subject-fields.ts";

/**
 * The case query in the service (docs/api-surface.md, The case query): the one way an operation
 * chooses Cases, Requirements, Decisions, or Records by a filter. It reads the Attributes the
 * filter may name under the caller's session, so one they cannot read is not found; resolves a
 * slug to its Attribute's id; refuses an illegal filter with the sentence `filterRefusal` gives at
 * the path the caller sent it under; and compiles the rest to SQL. Lists, Views, Audit packages,
 * the assistant's tools, and Insights all call `queryWhere`; none builds a filter of its own.
 */

/** Where the query looks: a Project's Cases (and their Requirements and Decisions), or an Object's Records. */
export type QueryPlace = { projectId: string } | { objectId: string };

/** The Attributes a filter in a place may name, archived ones too, so a saved View still reads. */
async function attributesOf(ctx: OperationContext, place: QueryPlace) {
  const where =
    "objectId" in place
      ? sql`a.object_id = ${place.objectId}::uuid`
      : sql`(a.project_id = ${place.projectId}::uuid OR (a.project_id IS NULL AND a.owner_kind = 'object'))`;
  return rows<QueryAttribute>(
    ctx.tx,
    sql`SELECT a.id, a.slug, a.name, a.type, a.is_multi_value, a.owner_kind, a.object_id, a.process_id,
               a.archived_at IS NOT NULL AS archived, a.config
          FROM attributes a WHERE ${where} ORDER BY a.id`,
  );
}

/** The fields a filter in a place may name, and how a key reads: an Attribute by id or slug. */
export interface QueryCatalog {
  /** Where it was read: a Project's, whose Process versions name the parts a filter holds, or an Object's. */
  place: QueryPlace;
  attributes: QueryAttribute[];
  fieldOf(subject: QuerySubject, key: string): SqlField | undefined | "ambiguous";
  /** The key as stored: an Attribute named by slug becomes `attribute:<id>`. */
  canonical(key: string): string;
}

const owners: Partial<Record<QuerySubject, { record: SQL; caseId?: SQL }>> = {
  cases: { record: sql`c.record_id`, caseId: sql`c.id` },
  records: { record: sql`records.id` },
};

/** The catalog of a place, its Attributes read once. */
export async function queryCatalog(
  ctx: OperationContext,
  place: QueryPlace,
): Promise<QueryCatalog> {
  const attributes = await attributesOf(ctx, place);
  const byRef = (ref: string) => {
    const byId = attributes.find((a) => a.id === ref);
    if (byId) return [byId];
    return attributes.filter((a) => a.slug === ref && !a.archived);
  };
  const canonical = (key: string) => {
    const ref = attributeRef(key);
    const found = ref === null ? [] : byRef(ref);
    return found.length === 1 ? `${ATTRIBUTE_FIELD}${found[0]?.id}` : key;
  };
  return {
    place,
    attributes,
    canonical,
    fieldOf(subject, key) {
      const ref = attributeRef(key);
      if (ref === null) return subjectFields[subject].find((f) => f.key === key);
      const owner = owners[subject];
      const found = owner ? byRef(ref) : [];
      if (found.length > 1) return "ambiguous";
      const a = found[0];
      return a && owner ? (attributeField(a, owner) ?? undefined) : undefined;
    },
  };
}

/** A filter with every Attribute named by its id, as a View stores one. */
function canonicalFilter(filter: QueryFilter, catalog: QueryCatalog): QueryFilter {
  if (isAnd(filter)) return { and: filter.and.map((f) => canonicalFilter(f, catalog)) };
  if (isOr(filter)) return { or: filter.or.map((f) => canonicalFilter(f, catalog)) };
  if (isNot(filter)) return { not: canonicalFilter(filter.not, catalog) };
  if (!isCondition(filter)) return filter;
  const value =
    filter.op === "matches" ? canonicalFilter(filter.value as QueryFilter, catalog) : filter.value;
  return {
    ...filter,
    field: catalog.canonical(filter.field),
    ...(value === undefined ? {} : { value }),
  };
}

/** Whether a row of the subject existed at the query's instant: an earlier one shows nothing made after it. */
function existedAt(subject: QuerySubject, env: QueryEnv): SQL {
  if (!env.asOf) return sql`true`;
  const at = sql`${env.at}::timestamptz`;
  switch (subject) {
    case "cases":
      return sql`c.started_at <= ${at}`;
    case "requirements":
      return sql`c.started_at <= ${at} AND cr.created_at <= ${at}`;
    case "decisions":
      return sql`d.occurred_at <= ${at}`;
    case "records":
      return sql`records.created_at <= ${at}`;
  }
}

/**
 * The zone a relative date's day is counted in: the Organization calendar's, the one its deadlines
 * count in, else UTC until one is set (DECISIONS.md, Relative dates count in the Organization's
 * calendar).
 */
export const queryZone = async (ctx: OperationContext) =>
  (await calendarOf(ctx.tx, { organizationId: ctx.session.organizationId }))?.timeZone ?? "UTC";

/** What `queryWhere` reads of a place before it compiles: its catalog and the calendar's zone. */
export interface QueryKnown {
  catalog: QueryCatalog;
  timeZone: string;
}

/** A filter as the caller sent it, and where, for the issue a refusal names. */
export interface SentFilter {
  filter: QueryFilter;
  path: (string | number)[];
}

/**
 * Filters of a subject as one predicate over its row (joined with AND), each checked against the
 * place's fields at the query's instant (`asOf`, else now) and named by Attribute id. Throws
 * `invalid` with the first refusal's sentence at the path its filter was sent under.
 */
export async function queryWhere(
  ctx: OperationContext,
  query: {
    subject: QuerySubject;
    place: QueryPlace;
    filters: SentFilter[];
    asOf: Date | null;
    /** Whom `me` names: the caller, unless a job judges a filter for someone else (a subscriber). */
    me?: string;
    /**
     * The place's catalog and the calendar's zone, already read, for a caller that compiles many
     * filters over one place in one transaction (the subscription judge, an Insight's halves).
     */
    known?: QueryKnown;
  },
): Promise<{ where: SQL; filters: QueryFilter[]; catalog: QueryCatalog; env: QueryEnv }> {
  const catalog = query.known?.catalog ?? (await queryCatalog(ctx, query.place));
  const filters = query.filters.map((f) => ({ ...f, filter: canonicalFilter(f.filter, catalog) }));
  const scope = { subject: query.subject, fieldOf: catalog.fieldOf, asOf: query.asOf !== null };
  for (const sent of filters) {
    const refusal = filterRefusal(sent.filter, scope);
    if (refusal) {
      throw invalid(refusal.message, [
        { path: [...sent.path, ...refusal.path], message: refusal.message },
      ]);
    }
  }
  const env: QueryEnv = {
    at: query.asOf ?? ctx.now,
    asOf: query.asOf !== null,
    timeZone: query.known?.timeZone ?? (await queryZone(ctx)),
    me: query.me ?? ctx.actor.id,
    fieldOf: (subject, key) => {
      const field = catalog.fieldOf(subject, key);
      return field === "ambiguous" ? undefined : field;
    },
  };
  const compiled = filters.map((f) => compileFilter(f.filter, query.subject, env));
  return {
    where: sql`(${sql.join([existedAt(query.subject, env), ...compiled], sql` AND `)})`,
    filters: filters.map((f) => f.filter),
    catalog,
    env,
  };
}

/**
 * A filter as a View stores it: checked against the place's fields, as of no instant, and named by
 * Attribute id; throws `invalid` with the refusal at `path`.
 */
export async function checkedFilter(
  ctx: OperationContext,
  query: {
    subject: QuerySubject;
    place: QueryPlace;
    filter: QueryFilter;
    path: (string | number)[];
  },
): Promise<{ filter: QueryFilter; catalog: QueryCatalog }> {
  const { filters, catalog } = await queryWhere(ctx, {
    subject: query.subject,
    place: query.place,
    filters: [{ filter: query.filter, path: query.path }],
    asOf: null,
  });
  // One filter in, one out.
  const [filter] = filters as [QueryFilter];
  return { filter, catalog };
}

/**
 * A filter of built-in fields alone, now, over a subject's rows in any Project the caller reads:
 * what a read across Projects, such as a Record's Cases, chooses its rows by.
 */
export function builtInWhere(
  ctx: OperationContext,
  subject: QuerySubject,
  filter: QueryFilter,
): SQL {
  const env: QueryEnv = {
    at: ctx.now,
    asOf: false,
    // Its callers' filters name no relative date, which alone reads the zone.
    timeZone: "UTC",
    me: ctx.actor.id,
    fieldOf: (s, key) => subjectFields[s].find((f) => f.key === key),
  };
  return compileFilter(filter, subject, env);
}

/**
 * The coverage an answer carries: how many rows, as of when, the zone its relative dates were
 * counted in, and the sentence saying so.
 */
export const coverageOf = (
  subject: QuerySubject,
  counted: number,
  asOf: Date | null,
  timeZone: string,
  own = false,
) => ({
  counted,
  as_of: asOf ? asOf.toISOString() : null,
  time_zone: timeZone,
  note: coverageNote({ subject, counted, asOf, own }),
});

/**
 * Whether a filter's rows over a subject change with the clock alone, with no write: it names a
 * built-in field whose SQL at now reads the instant (`clock`), or a relative date, which counts from
 * the query's day. A Case filter inside a Requirement's or a Decision's is read over Cases.
 */
export function readsTheClock(subject: QuerySubject, filter: QueryFilter): boolean {
  if (isAnd(filter)) return filter.and.some((f) => readsTheClock(subject, f));
  if (isOr(filter)) return filter.or.some((f) => readsTheClock(subject, f));
  if (isNot(filter)) return readsTheClock(subject, filter.not);
  if (!isCondition(filter)) return false;
  const field = subjectFields[subject].find((f) => f.key === filter.field);
  if (filter.op === "matches")
    return readsTheClock(field?.nested ?? "cases", filter.value as QueryFilter);
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  return field?.clock === true || values.some(isRelative);
}

/** Whether a built-in field of a subject reads the clock at now (`SqlField.clock`). */
export const isClockField = (subject: QuerySubject, key: string) =>
  subjectFields[subject].some((f) => f.key === key && f.clock === true);
