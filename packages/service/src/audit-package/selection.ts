import { formatInstant } from "@ofrecord/engine";
import type { AuditFilterTerm } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { caseListFilter } from "@ofrecord/schemas/contracts/cases";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseListWhere, stateNames } from "../cases/reads.ts";
import { invalid, notFound } from "../errors.ts";
import { actorNames } from "../members.ts";
import type { QueryCatalog } from "../query/index.ts";
import { filterSentence } from "../query/words.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

type Filter = z.infer<typeof caseListFilter>;
type Value = string | boolean | Date;
export type PackageCase = { id: string; number: number; started_at: Date };

/**
 * How the case list names a term's value, read under the requester's session: a Process, a
 * person, a Stage, Requirement, or Milestone, or a Record by name, a Party filter's Record after
 * its Object ("Vendor: Vendor 12"), an instant as the timeline prints one, anything else as it is.
 */
const termText: Partial<
  Record<keyof Filter, (ctx: OperationContext, value: Value, projectId: string) => Promise<string>>
> = {
  process_id: async (ctx, id) =>
    (await one<{ name: string }>(ctx.tx, sql`SELECT name FROM processes WHERE id = ${id}`))?.name ??
    "A process",
  assignee_actor_id: async (ctx, id) =>
    (await actorNames(ctx.tx, [String(id)]))[String(id)] ?? "Someone",
  stage_id: partName("stages"),
  requirement_id: partName("requirements"),
  milestone_id: partName("milestones"),
  record_id: (ctx, id) => recordName(ctx, String(id)),
  party_record_id: async (ctx, id) => {
    const object = await one<{ name: string }>(
      ctx.tx,
      sql`SELECT o.name FROM records r JOIN objects o ON o.id = r.object_id WHERE r.id = ${id}`,
    );
    return `${object?.name ?? "Record"}: ${await recordName(ctx, String(id))}`;
  },
  final_state: async (_, state) => stateNames[state as keyof typeof stateNames],
  overdue: async (_, overdue) => (overdue ? "Yes" : "No"),
  delivery_failed: async (_, failed) => (failed ? "Yes" : "No"),
  no_one_able: async (_, none) => (none ? "Yes" : "No"),
  started_by: async (ctx, id) => (await actorNames(ctx.tx, [String(id)]))[String(id)] ?? "Someone",
  following: async (_, following) => (following ? "Yes" : "No"),
  started_from: async (_, at) => formatInstant(at as Date),
  started_until: async (_, at) => formatInstant(at as Date),
};

/** A part of a Process definition by id, named as the current version of a Project's Process names it. */
function partName(part: "stages" | "requirements" | "milestones") {
  return async (ctx: OperationContext, id: Value, projectId: string) =>
    (
      await one<{ name: string }>(
        ctx.tx,
        sql`SELECT x->>'name' AS name FROM processes p JOIN process_versions v ON v.id = p.current_version_id,
                   jsonb_array_elements(v.definition->${part}) x
             WHERE p.project_id = ${projectId} AND x->>'id' = ${String(id)} ORDER BY p.id LIMIT 1`,
      )
    )?.name ?? String(id);
}

async function recordName(ctx: OperationContext, recordId: string): Promise<string> {
  const names = await recordDisplayNames(ctx.tx, [{ record_id: recordId, number: 0 }], null);
  return names.text(recordId) ?? "A record";
}

/**
 * Each term the filter gives, in the order `list-cases` names its fields, `me` as the requester;
 * the filter tree as one term, its JSON beside it in words.
 */
async function filterTerms(
  ctx: OperationContext,
  filter: Filter,
  projectId: string,
  catalog: QueryCatalog,
): Promise<AuditFilterTerm[]> {
  const terms: AuditFilterTerm[] = [];
  for (const field of Object.keys(caseListFilter.shape) as (keyof Filter)[]) {
    const given = filter[field];
    if (given === undefined) continue;
    if (field === "filter") {
      const tree = given as NonNullable<Filter["filter"]>;
      const text = await filterSentence(ctx, tree, catalog);
      terms.push({ field, value: JSON.stringify(tree), text });
      continue;
    }
    const value = (
      (field === "assignee_actor_id" || field === "started_by") && given === "me"
        ? ctx.actor.id
        : given
    ) as Value;
    const text = (await termText[field]?.(ctx, value, projectId)) ?? String(value);
    terms.push({ field, value: value instanceof Date ? value.toISOString() : value, text });
  }
  return terms;
}

/**
 * The Cases a package of several names (docs/audit-package.md, Inputs), read under the requester's
 * session, so a Case they cannot read is not found; in id order, the order the package reads and
 * prints them in. A filter is resolved now, and its terms recorded with what they name.
 */
export async function packageCases(
  ctx: OperationContext,
  input: z.infer<typeof contracts.generateCasesAuditPackage.input>,
): Promise<{ cases: PackageCase[]; terms: AuditFilterTerm[] | null }> {
  const columns = sql`c.id, c.number, c.started_at`;
  if (input.filter === undefined) {
    const ids = [...new Set(input.case_ids)];
    const cases = await rows<PackageCase>(
      ctx.tx,
      sql`SELECT ${columns} FROM cases c WHERE c.project_id = ${input.project_id} AND c.id = ANY(${uuidArray(ids)}) ORDER BY c.id`,
    );
    if (cases.length < ids.length) throw notFound("That case was not found.");
    return { cases, terms: null };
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
  return { cases, terms: await filterTerms(ctx, filter, input.project_id, catalog) };
}
