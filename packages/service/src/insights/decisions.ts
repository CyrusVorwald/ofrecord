import * as contracts from "@ofrecord/schemas/contracts/insights";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { actorNames } from "../members.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { namesDocument } from "../query/evidence.ts";
import { coverageOf, queryWhere } from "../query/index.ts";
import { filterSentence } from "../query/words.ts";
import { implement } from "../registry/definition.ts";
import { exactlyOne } from "../session/index.ts";
import { readsOwnOnly } from "./compute.ts";
import { subjectFrom } from "./rows.ts";

/**
 * The Decisions list (docs/api-surface.md, `list-decisions`; wave 6): where a drill on Decisions
 * lands, and how a supervisor reads how Decisions were made. Its rows are chosen by the one case
 * query over Decisions; the list's Cases are `case matches` their filter.
 */

type Item = z.input<typeof contracts.DecisionListItem>;
type Found = Omit<Item, "decided_by" | "on_behalf_of"> & {
  actor_id: string;
  on_behalf_of_actor_id: string | null;
};

const sort = {
  name: "list-decisions",
  direction: "desc" as const,
  keys: [instantKey(sql`d.occurred_at`), idKey(sql`d.id`)],
};

/** Documents a Decision names that its decider opened before deciding (case_opens, wave 4). */
const opened = sql`(SELECT count(DISTINCT e.id)::int FROM evidence e JOIN case_opens o
                      ON o.case_id = e.case_id AND o.document_version_id = e.document_version_id
                     WHERE e.id = ANY(d.evidence_ids) AND o.actor_id = d.actor_id AND o.opened_at < d.occurred_at)`;

export const listDecisions = implement(contracts.listDecisions, {
  scope: "project",
  async handler(ctx, input) {
    const asOf = input.as_of ?? null;
    const query = await queryWhere(ctx, {
      subject: "decisions",
      place: { projectId: input.project_id },
      filters: input.filter ? [{ filter: input.filter, path: ["filter"] }] : [],
      asOf,
    });
    const where = sql`c.project_id = ${input.project_id} AND ${query.where}`;
    const found = await pagedRowsBy<Found>(
      ctx.tx,
      input,
      sort,
      (p) =>
        sql`SELECT d.id, c.id AS case_id, c.number AS case_number, c.title AS case_title, cr.requirement_id,
                   d.requirement_name_snapshot AS requirement_name, d.outcome, d.effect, d.actor_id, d.on_behalf_of_actor_id,
                   d.occurred_at AS decided_at, d.channel, d.identification_method AS how_identified,
                   (SELECT count(*)::int FROM evidence e WHERE e.id = ANY(d.evidence_ids) AND e.document_version_id IS NOT NULL) AS evidence_named,
                   CASE WHEN ${namesDocument()} THEN ${opened} ELSE 0 END AS evidence_opened,
                   (SELECT o.outcome FROM case_history h JOIN draft_outcomes o ON o.draft_id = (h.detail->'draft'->>'id')::uuid
                     WHERE h.id = d.history_id) AS draft${p.keys}
              FROM ${subjectFrom("decisions")}
             WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    const names = await actorNames(ctx.tx, [
      ...new Set(found.items.flatMap((r) => [r.actor_id, r.on_behalf_of_actor_id ?? []].flat())),
    ]);
    const person = (id: string) => ({ id, name: names[id] ?? "Someone" });
    const total =
      input.cursor === undefined
        ? (
            await exactlyOne<{ n: number }>(
              ctx.tx,
              sql`SELECT count(*)::int AS n FROM ${subjectFrom("decisions")} WHERE ${where}`,
              "count",
            )
          ).n
        : null;
    const words =
      input.cursor === undefined && query.filters[0]
        ? await filterSentence(ctx, query.filters[0], query.catalog, "decisions")
        : null;
    return {
      next_cursor: found.next_cursor,
      total,
      filter_words: words,
      coverage:
        total === null
          ? null
          : coverageOf(
              "decisions",
              total,
              asOf,
              query.env.timeZone,
              readsOwnOnly(ctx, input.project_id),
            ),
      items: found.items.map(({ actor_id, on_behalf_of_actor_id, ...row }) => ({
        ...row,
        decided_by: person(actor_id),
        on_behalf_of: on_behalf_of_actor_id ? person(on_behalf_of_actor_id) : null,
      })),
    };
  },
});
