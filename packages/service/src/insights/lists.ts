import type { QueryFilter } from "@ofrecord/schemas/query";
import { type SQL, sql } from "drizzle-orm";
import { coverageOf, queryWhere } from "../query/index.ts";
import { filterSentence } from "../query/words.ts";
import type { OperationContext } from "../registry/definition.ts";
import { exactlyOne } from "../session/index.ts";
import { readsOwnOnly } from "./compute.ts";
import { type InsightSubject, subjectFrom } from "./rows.ts";

/**
 * What the Decisions and Requirements lists share (wave 6): their rows chosen by the one case query
 * over their subject, and on the first page the count, the coverage line, and the filter in words.
 */
export async function subjectList(
  ctx: OperationContext,
  subject: Exclude<InsightSubject, "cases">,
  input: {
    project_id: string;
    filter?: QueryFilter | undefined;
    as_of?: Date | undefined;
    cursor?: string | undefined;
  },
) {
  const asOf = input.as_of ?? null;
  const query = await queryWhere(ctx, {
    subject,
    place: { projectId: input.project_id },
    filters: input.filter ? [{ filter: input.filter, path: ["filter"] }] : [],
    asOf,
  });
  const where: SQL = sql`c.project_id = ${input.project_id} AND ${query.where}`;
  const first = input.cursor === undefined;
  const total = first
    ? (
        await exactlyOne<{ n: number }>(
          ctx.tx,
          sql`SELECT count(*)::int AS n FROM ${subjectFrom(subject)} WHERE ${where}`,
          "count",
        )
      ).n
    : null;
  return {
    query,
    where,
    head: {
      total,
      filter_words:
        first && query.filters[0]
          ? await filterSentence(ctx, query.filters[0], query.catalog, subject)
          : null,
      coverage:
        total === null
          ? null
          : coverageOf(
              subject,
              total,
              asOf,
              query.env.timeZone,
              readsOwnOnly(ctx, input.project_id),
            ),
    },
  };
}
