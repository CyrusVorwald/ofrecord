import type { AuditFilterTerm, AuditFilterTree } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { caseListFilter } from "@ofrecord/schemas/contracts/cases";
import {
  allOf,
  type CaseFilterShortcuts,
  isAnd,
  isCondition,
  isNot,
  isOr,
  type QueryFilter,
  type QuerySubject,
  type QueryValue,
  shortcutConditions,
} from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListWhere } from "../cases/reads.ts";
import { caseNotFound, invalid } from "../errors.ts";
import { actorNames } from "../members.ts";
import type { QueryCatalog } from "../query/index.ts";
import { filterSentence } from "../query/words.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

type Filter = z.infer<typeof caseListFilter>;
type Value = string | boolean | Date;
export type PackageCase = { id: string; number: number; started_at: Date };
/** How a filter chose a package's Cases: its flat terms and search, and its tree (quality B-10). */
export type PackageFilter = { terms: AuditFilterTerm[]; tree: AuditFilterTree | null };

/**
 * The tree with "me" read as `me` in each person field's values, nested Case filters included, as
 * the query reads it (query/compile.ts), each person once; and whether the tree names "me" there or
 * asks for Following, which is the reader's own.
 */
function meRead(
  filter: QueryFilter,
  catalog: QueryCatalog,
  me: string,
  at: QuerySubject = "cases",
): { filter: QueryFilter; named: boolean } {
  const each = (fs: readonly QueryFilter[]) => fs.map((f) => meRead(f, catalog, me, at));
  if (isAnd(filter) || isOr(filter)) {
    const read = each(isAnd(filter) ? filter.and : filter.or);
    const filters = read.map((r) => r.filter);
    return {
      filter: isAnd(filter) ? { and: filters } : { or: filters },
      named: read.some((r) => r.named),
    };
  }
  if (isNot(filter)) {
    const read = meRead(filter.not, catalog, me, at);
    return { filter: { not: read.filter }, named: read.named };
  }
  if (!isCondition(filter)) return { filter, named: false };
  if (filter.op === "matches") {
    const read = meRead(filter.value as QueryFilter, catalog, me, "cases");
    return { filter: { ...filter, value: read.filter }, named: read.named };
  }
  if (filter.field === "following") return { filter, named: true };
  const field = catalog.fieldOf(at, filter.field);
  if (!field || field === "ambiguous" || field.kind !== "person" || !Array.isArray(filter.value))
    return { filter, named: false };
  const values = filter.value as unknown[];
  if (!values.includes("me")) return { filter, named: false };
  return {
    filter: {
      ...filter,
      value: [...new Set(values.map((v) => (v === "me" ? me : v)))] as QueryValue,
    },
    named: true,
  };
}

/**
 * The tree as given, "me" kept as typed; who "me" was, recorded beside it; and the sentence, which
 * names them where the tree says "me" (owner, after the PR 6 review).
 */
async function treeOf(
  ctx: OperationContext,
  filter: QueryFilter,
  catalog: QueryCatalog,
): Promise<AuditFilterTree> {
  const read = meRead(filter, catalog, ctx.actor.id);
  const me = read.named
    ? {
        id: ctx.actor.id,
        name: (await actorNames(ctx.tx, [ctx.actor.id]))[ctx.actor.id] ?? ctx.actor.displayName,
      }
    : null;
  return { filter, me, text: await filterSentence(ctx, read.filter, catalog) };
}

/**
 * Each flat term the filter gives, in the order `list-cases` names its fields, `me` as the
 * requester, each in the words the case list says it in, as the condition it names (quality K-3);
 * the search says what it searched for. The tree, with its Attributes by id and a "me" as typed,
 * is kept as a tree beside them, with who "me" was and its sentence (quality B-10).
 */
async function filterTerms(
  ctx: OperationContext,
  filter: Filter,
  catalog: QueryCatalog,
): Promise<PackageFilter> {
  const terms: AuditFilterTerm[] = [];
  let tree: AuditFilterTree | null = null;
  for (const field of Object.keys(caseListFilter.shape) as (keyof Filter)[]) {
    const given = filter[field];
    if (given === undefined) continue;
    if (field === "filter") {
      tree = await treeOf(ctx, given as NonNullable<Filter["filter"]>, catalog);
      continue;
    }
    if (field === "q") {
      terms.push({ field, value: String(given), text: `Search: "${String(given)}"` });
      continue;
    }
    const value = (
      (field === "assignee_actor_id" || field === "started_by") && given === "me"
        ? ctx.actor.id
        : given
    ) as Value;
    const conditions = shortcutConditions({ [field]: value } as CaseFilterShortcuts);
    const text = await filterSentence(ctx, allOf(...conditions), catalog);
    terms.push({ field, value: value instanceof Date ? value.toISOString() : value, text });
  }
  return { terms, tree };
}

/**
 * The Cases a package of several names (docs/audit-package.md, Inputs), read under the requester's
 * session, so a Case they cannot read is not found; in id order, the order the package reads and
 * prints them in. A filter is resolved now, and its terms recorded with what they name.
 */
export async function packageCases(
  ctx: OperationContext,
  input: z.infer<typeof contracts.generateCasesAuditPackage.input>,
): Promise<{ cases: PackageCase[]; chosen: PackageFilter | null }> {
  const columns = sql`c.id, c.number, c.started_at`;
  if (input.filter === undefined) {
    const ids = [...new Set(input.case_ids)];
    const cases = await rows<PackageCase>(
      ctx.tx,
      sql`SELECT ${columns} FROM cases c WHERE c.project_id = ${input.project_id} AND c.id = ANY(${uuidArray(ids)}) ORDER BY c.id`,
    );
    if (cases.length < ids.length) throw caseNotFound();
    return { cases, chosen: null };
  }
  const { where, catalog, filters } = await caseListWhere(ctx, input.project_id, input.filter);
  const cases = await rows<PackageCase>(
    ctx.tx,
    sql`SELECT ${columns} FROM cases c WHERE ${where}
         ORDER BY c.id LIMIT ${contracts.MAX_PACKAGE_CASES + 1}`,
  );
  if (cases.length === 0) throw invalid("No cases match this filter.");
  if (cases.length > contracts.MAX_PACKAGE_CASES)
    throw invalid(`${contracts.PACKAGE_CASES_LIMIT} Narrow the filter.`);
  // The tree as stored: its Attributes named by id.
  const tree = input.filter.filter ? filters.at(-1) : undefined;
  const filter = tree ? { ...input.filter, filter: tree } : input.filter;
  return { cases, chosen: await filterTerms(ctx, filter, catalog) };
}
