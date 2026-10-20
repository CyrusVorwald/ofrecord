import { joinNames } from "@ofrecord/engine";
import { contextShapes, contextShapeWords } from "@ofrecord/schemas/context";
import {
  conditionsOf,
  isAnd,
  isCondition,
  isNot,
  isOr,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
  type QuerySubject,
  timelinessWords,
} from "@ofrecord/schemas/query";
import { conditionWords, type QueryWhen } from "@ofrecord/schemas/query-check";
import { sql } from "drizzle-orm";
import { actorNames } from "../members.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import { optionsOf } from "../records/values.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { type QueryCatalog, queryZone } from "./index.ts";

/**
 * A filter in words, every id named as the reader would see it: a Process, a person, a Record, an
 * option, a Stage, Requirement, or Milestone of the Project's Processes, a state. What an Audit
 * package records beside the filter it was made with, and what a coverage line can quote.
 */

const stateWords: Record<string, string> = {
  active: "Active",
  approved: "Approved",
  closed: "Closed",
  rejected: "Rejected",
};

type Named = "process" | "person" | "record" | "part";
const parts = ["stage", "open_requirement", "milestone", "requirement"];

/** What a field's values name, when they are ids a reader knows by name. */
function namedBy(field: QueryField): Named | null {
  if (field.key === "process") return "process";
  if (field.kind === "person") return "person";
  if (field.kind === "reference") return "record";
  return parts.includes(field.key) ? "part" : null;
}

const namedOf = (field: QueryField | undefined | "ambiguous") =>
  field && field !== "ambiguous" ? namedBy(field) : null;
/** A list's ids, "me" aside. */
const idsIn = (values: readonly unknown[]) =>
  values.filter((v): v is string => typeof v === "string" && v !== "me");

/** The ids a filter names, by what they name, nested Case filters included. */
function namedIds(filter: QueryFilter, catalog: QueryCatalog, subject: QuerySubject) {
  const ids: Record<Named, Set<string>> = {
    process: new Set(),
    person: new Set(),
    record: new Set(),
    part: new Set(),
  };
  const visit = (c: QueryCondition, at: QuerySubject): void => {
    if (c.op === "matches") {
      for (const inner of conditionsOf(c.value as QueryFilter)) visit(inner, "cases");
      return;
    }
    const named = namedOf(catalog.fieldOf(at, c.field));
    if (named && Array.isArray(c.value)) for (const v of idsIn(c.value)) ids[named].add(v);
  };
  for (const c of conditionsOf(filter)) visit(c, subject);
  return ids;
}

/** Names for the ids a filter holds, read once under the caller's session. */
async function namesFor(
  ctx: OperationContext,
  filter: QueryFilter,
  catalog: QueryCatalog,
  subject: QuerySubject,
) {
  const ids = namedIds(filter, catalog, subject);
  const names = new Map<string, string>();
  const processes = await rows<{ id: string; name: string }>(
    ctx.tx,
    sql`SELECT id::text, name FROM processes WHERE id = ANY(${uuidArray([...ids.process])})`,
  );
  for (const p of processes) names.set(p.id, p.name);
  for (const [id, name] of Object.entries(await actorNames(ctx.tx, [...ids.person])))
    names.set(id, name);
  const records = await recordDisplayNames(
    ctx.tx,
    [...ids.record].map((record_id) => ({ record_id, number: 0 })),
    null,
  );
  for (const id of ids.record) names.set(id, records.text(id) ?? "A record");
  const parts = await rows<{ id: string; name: string }>(
    ctx.tx,
    sql`SELECT DISTINCT ON (x->>'id') x->>'id' AS id, x->>'name' AS name
          FROM processes p JOIN process_versions v ON v.id = p.current_version_id,
               jsonb_array_elements(COALESCE(v.definition->'stages', '[]') || COALESCE(v.definition->'requirements', '[]') || COALESCE(v.definition->'milestones', '[]')) x
         WHERE x->>'id' = ANY(${textArray([...ids.part])}) ORDER BY x->>'id', p.id`,
  );
  for (const p of parts) names.set(p.id, p.name);
  for (const a of catalog.attributes) for (const o of optionsOf(a.config)) names.set(o.id, o.label);
  return names;
}

/** A filter said with the names a reader knows. */
class Sayer {
  readonly catalog: QueryCatalog;
  readonly label: (value: string) => string;
  readonly when: QueryWhen;

  constructor(catalog: QueryCatalog, label: (value: string) => string, when: QueryWhen) {
    this.catalog = catalog;
    this.label = label;
    this.when = when;
  }

  say(f: QueryFilter, at: QuerySubject, nested: boolean): string {
    if (isAnd(f)) return this.branch(f.and, "and", at, nested);
    if (isOr(f)) return this.branch(f.or, "or", at, nested);
    if (isNot(f)) return `not ${this.say(f.not, at, true)}`;
    return isCondition(f) ? this.condition(f, at) : "";
  }

  private branch(
    list: readonly QueryFilter[],
    join: "and" | "or",
    at: QuerySubject,
    nested: boolean,
  ) {
    const said = list.map((x) => this.say(x, at, true));
    if (said.length === 0) return join === "and" ? "every row" : "no row";
    const joined = joinNames(said, join);
    return nested && said.length > 1 ? `(${joined})` : joined;
  }

  private condition(c: QueryCondition, at: QuerySubject) {
    const field = this.catalog.fieldOf(at, c.field);
    if (!field || field === "ambiguous") return c.field;
    if (c.op === "matches")
      return `${field.name} matches ${this.say(c.value as QueryFilter, "cases", true)}`;
    const words = conditionWords(c, field, this.label, this.when);
    return [words.field, words.op, words.value].filter(Boolean).join(" ");
  }
}

/**
 * "Amount more than 10,000 and State is any of Active", nested groups in brackets, a relative date
 * with the days it named now ("Started in the last 4 weeks · 17 Sept to 15 Oct").
 */
export async function filterSentence(
  ctx: OperationContext,
  filter: QueryFilter,
  catalog: QueryCatalog,
  subject: QuerySubject = "cases",
): Promise<string> {
  const names = await namesFor(ctx, filter, catalog, subject);
  const label = (v: string) =>
    names.get(v) ??
    stateWords[v] ??
    timelinessWords[v as keyof typeof timelinessWords] ??
    (contextShapes.includes(v) ? contextShapeWords(v) : v);
  const when = { at: ctx.now, timeZone: await queryZone(ctx) };
  return new Sayer(catalog, label, when).say(filter, subject, false);
}
