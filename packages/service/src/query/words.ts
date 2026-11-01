import { formatDate, formatInstant, humanizeKey, joinNames } from "@ofrecord/engine";
import { contextShapes, contextShapeWords } from "@ofrecord/schemas/context";
import {
  actorOfValue,
  caseStateWords,
  conditionsOf,
  evidenceWords,
  isAnd,
  isCondition,
  isNot,
  isOr,
  isRelative,
  type QueryCondition,
  type QueryField,
  type QueryFilter,
  type QuerySubject,
  roleOfValue,
  timelinessWords,
} from "@ofrecord/schemas/query";
import { conditionWords, type QueryWhen } from "@ofrecord/schemas/query-check";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { actorNames } from "../members.ts";
import { recordNames } from "../records/display-name.ts";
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

type Named = "process" | "person" | "record" | "part" | "policy_version";
const parts = ["stage", "open_requirement", "milestone", "requirement"];

/** What a field's values name, when they are ids a reader knows by name. */
function namedBy(field: QueryField): Named | null {
  if (field.key === "process") return "process";
  if (field.key === "policy_version") return "policy_version";
  if (field.kind === "person") return "person";
  if (field.kind === "reference") return "record";
  return parts.includes(field.key) ? "part" : null;
}

const namedOf = (field: QueryField | undefined | "ambiguous") =>
  field && field !== "ambiguous" ? namedBy(field) : null;
/** A list's ids, "me" aside. */
const idsIn = (values: readonly unknown[]) =>
  values.filter((v): v is string => typeof v === "string" && v !== "me");

/**
 * A condition's ids to name: Waiting on's Role is named by itself, and a person an assignment
 * names by their id (RL-4).
 */
const idsOf = (named: Named, values: readonly unknown[]): string[] =>
  idsIn(values).flatMap((v) =>
    named !== "person" ? [v] : roleOfValue(v) !== null ? [] : [actorOfValue(v) ?? v],
  );

/** The ids a filter names, by what they name, nested Case filters included. */
function namedIds(filter: QueryFilter, catalog: QueryCatalog, subject: QuerySubject) {
  const ids: Record<Named, Set<string>> = {
    process: new Set(),
    person: new Set(),
    record: new Set(),
    part: new Set(),
    policy_version: new Set(),
  };
  const visit = (c: QueryCondition, at: QuerySubject): void => {
    if (c.op === "matches") {
      for (const inner of conditionsOf(c.value as QueryFilter)) visit(inner, "cases");
      return;
    }
    const named = namedOf(catalog.fieldOf(at, c.field));
    if (named && Array.isArray(c.value)) for (const id of idsOf(named, c.value)) ids[named].add(id);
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
  // Each lookup runs only for ids the filter names: most name none of most kinds.
  const read = <T>(found: Set<string>, query: () => Promise<T[]>) =>
    found.size === 0 ? Promise.resolve([]) : query();
  const processes = await read(ids.process, () =>
    rows<{ id: string; name: string }>(
      ctx.tx,
      sql`SELECT id::text, name FROM processes WHERE id = ANY(${uuidArray([...ids.process])})`,
    ),
  );
  for (const p of processes) names.set(p.id, p.name);
  for (const [id, name] of Object.entries(await actorNames(ctx.tx, [...ids.person])))
    names.set(id, name);
  if (ids.record.size > 0) {
    const records = await recordNames(ctx.tx, [...ids.record], null);
    for (const id of ids.record) names.set(id, records.text(id) ?? "A record");
  }
  // A Record has no parts; a Project's are named by its own Processes alone.
  const place = catalog.place;
  const parts = await read("projectId" in place ? ids.part : new Set(), () =>
    rows<{ id: string; name: string }>(
      ctx.tx,
      // The current version's name, else the newest version that had the part: a Requirement since
      // removed keeps the name it was decided under (wave 6, Insights).
      sql`SELECT DISTINCT ON (x->>'id') x->>'id' AS id, x->>'name' AS name
          FROM processes p JOIN process_versions v ON v.process_id = p.id,
               jsonb_array_elements(COALESCE(v.definition->'stages', '[]') || COALESCE(v.definition->'requirements', '[]') || COALESCE(v.definition->'milestones', '[]')) x
         WHERE p.project_id = ${"projectId" in place ? place.projectId : null}::uuid
           AND x->>'id' = ANY(${textArray([...ids.part])})
         ORDER BY x->>'id', (v.id = p.current_version_id) DESC, v.version_number DESC, p.id`,
    ),
  );
  for (const p of parts) names.set(p.id, p.name);
  // A step added to a case by command is in no version: named as its case names it (clarity
  // critique, lists: "expedited-sign-off" shown for its name).
  const unnamed = new Set([...ids.part].filter((id) => !names.has(id)));
  const added = await read("projectId" in place ? unnamed : new Set(), () =>
    rows<{ id: string; name: string }>(
      ctx.tx,
      sql`SELECT DISTINCT ON (requirement_id) requirement_id AS id, name FROM case_requirements
           WHERE project_id = ${"projectId" in place ? place.projectId : null}::uuid
             AND requirement_id = ANY(${textArray([...unnamed])}) AND name IS NOT NULL
           ORDER BY requirement_id, id DESC`,
    ),
  );
  for (const p of added) names.set(p.id, p.name);
  // A policy version by its policy's name and its number: "Delegation of authority, version 2".
  const versions = await read(ids.policy_version, () =>
    rows<{ id: string; name: string }>(
      ctx.tx,
      sql`SELECT v.id::text, p.name || ', version ' || v.version_number AS name
            FROM policy_versions v JOIN policies p ON p.id = v.policy_id
           WHERE v.id = ANY(${uuidArray([...ids.policy_version].filter(isRowId))})`,
    ),
  );
  for (const v of versions) names.set(v.id, v.name);
  for (const a of catalog.attributes) for (const o of optionsOf(a.config)) names.set(o.id, o.label);
  return names;
}

/** A value as a reader knows it: its name, a state's, a timeliness's, or an evidence state's words. */
const labelOf = (names: Map<string, string>) => (v: string) =>
  names.get(v) ??
  names.get(actorOfValue(v) ?? "") ??
  (roleOfValue(v) !== null ? `${roleOfValue(v)} role` : undefined) ??
  caseStateWords[v as keyof typeof caseStateWords] ??
  timelinessWords[v as keyof typeof timelinessWords] ??
  evidenceWords[v as keyof typeof evidenceWords] ??
  (contextShapes.includes(v) ? contextShapeWords(v) : undefined) ??
  // A key in words where nothing names it: `signed_in` is "Signed in", `expedited-sign-off`
  // "Expedited sign off"; an id stays as it is.
  (/^[a-z][a-z_-]*$/.test(v) ? humanizeKey(v) : v);

/**
 * Each value of a field by the name a reader knows it by, as a chip naming it would say it: what
 * labels a slice or a segment of an Insight (wave 6), so a group and the condition that drills
 * into it read the same.
 */
export async function valueNames(
  ctx: OperationContext,
  query: { subject: QuerySubject; field: string; values: string[]; catalog: QueryCatalog },
): Promise<Map<string, string>> {
  const filter: QueryFilter = { field: query.field, op: "any_of", value: query.values };
  const label = labelOf(await namesFor(ctx, filter, query.catalog, query.subject));
  return new Map(query.values.map((v) => [v, label(v)]));
}

/**
 * Whether a field holds exactly one value on every row, so "not before" is "on or after": a Case's
 * start, which `cases.started_at` never leaves empty. A test of any other field is wrapped in
 * `COALESCE(..., false)` (compile.ts), so its negation also matches a row with no value.
 */
const alwaysOne = (at: QuerySubject, field: string) => at === "cases" && field === "started";

/** A filter said with the names a reader knows. */
class Sayer {
  readonly catalog: QueryCatalog;
  readonly label: (value: string) => string;
  readonly when: QueryWhen;
  /** Whose follows `following` reads: the reader, by name, so the words say whose they are. */
  readonly follower: string;

  constructor(
    catalog: QueryCatalog,
    label: (value: string) => string,
    when: QueryWhen,
    follower: string,
  ) {
    this.catalog = catalog;
    this.label = label;
    this.when = when;
    this.follower = follower;
  }

  say(f: QueryFilter, at: QuerySubject, nested: boolean): string {
    if (isAnd(f)) return this.branch(f.and, "and", at, nested);
    if (isOr(f)) return this.branch(f.or, "or", at, nested);
    if (isNot(f)) {
      // "Started on or after 3 May 2026", never "not Started before" (quality K-3), but only where
      // the field always holds one value: elsewhere "not ... before" also matches a row with none.
      if (isCondition(f.not) && f.not.op === "before" && alwaysOne(at, f.not.field))
        return this.condition(f.not, at, "on or after");
      return `not ${this.say(f.not, at, true)}`;
    }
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

  private condition(c: QueryCondition, at: QuerySubject, op?: string) {
    const field = this.catalog.fieldOf(at, c.field);
    if (!field || field === "ambiguous") return c.field;
    if (c.op === "matches")
      return `${field.name} matches ${this.say(c.value as QueryFilter, "cases", true)}`;
    // Following is relative to its reader: "Followed by Ana Ruiz" (quality K-18).
    if (c.field === "following" && typeof c.value === "boolean")
      return `${c.value ? "Followed" : "Not followed"} by ${this.follower}`;
    const words = conditionWords(c, field, this.label, this.when);
    // An instant as the timeline prints one, a day as a date is written (quality K-3).
    const value =
      typeof c.value === "string" && !isRelative(c.value) && !Number.isNaN(Date.parse(c.value))
        ? field.kind === "instant"
          ? formatInstant(new Date(c.value))
          : field.kind === "date"
            ? formatDate(new Date(`${String(c.value).slice(0, 10)}T00:00:00Z`))
            : words.value
        : words.value;
    return [words.field, op ?? words.op, value].filter(Boolean).join(" ");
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
  const label = labelOf(await namesFor(ctx, filter, catalog, subject));
  const when = { at: ctx.now, timeZone: await queryZone(ctx) };
  const follower = conditionsOf(filter).some((c) => c.field === "following")
    ? ((await actorNames(ctx.tx, [ctx.actor.id]))[ctx.actor.id] ?? ctx.actor.displayName)
    : "";
  return new Sayer(catalog, label, when, follower).say(filter, subject, false);
}
