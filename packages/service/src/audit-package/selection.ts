import type { AuditFilterTerm, AuditFilterTree } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { caseListFilter } from "@ofrecord/schemas/contracts/cases";
import { allOf, type CaseFilterShortcuts, shortcutConditions } from "@ofrecord/schemas/query";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListWhere } from "../cases/reads.ts";
import { caseNotFound, invalid } from "../errors.ts";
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
 * Each flat term the filter gives, in the order `list-cases` names its fields, `me` as the
 * requester, each in the words the case list says it in, as the condition it names (quality K-3);
 * the search says what it searched for. The tree, with its Attributes by id, is kept as a tree
 * beside them, with its sentence (quality B-10).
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
      const resolved = given as NonNullable<Filter["filter"]>;
      tree = { filter: resolved, text: await filterSentence(ctx, resolved, catalog) };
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
