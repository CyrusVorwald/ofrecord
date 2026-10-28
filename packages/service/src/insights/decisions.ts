import { SOMEONE } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/insights";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { actorNames } from "../members.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { namedDocumentCount, openedEvidenceCount } from "../query/evidence.ts";
import { implement } from "../registry/definition.ts";
import { subjectList } from "./lists.ts";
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

export const listDecisions = implement(contracts.listDecisions, {
  scope: "project",
  async handler(ctx, input) {
    const { where, head } = await subjectList(ctx, "decisions", input);
    const found = await pagedRowsBy<Found>(
      ctx.tx,
      input,
      sort,
      (p) =>
        sql`SELECT d.id, c.id AS case_id, c.number AS case_number, c.title AS case_title, cr.requirement_id,
                   d.requirement_name_snapshot AS requirement_name, d.outcome, d.effect, d.actor_id, d.on_behalf_of_actor_id,
                   d.occurred_at AS decided_at, d.channel, d.identification_method AS how_identified,
                   ${namedDocumentCount()} AS evidence_named, ${openedEvidenceCount()} AS evidence_opened,
                   (SELECT o.outcome FROM case_history h JOIN draft_outcomes o ON o.draft_id = (h.detail->'draft'->>'id')::uuid
                     WHERE h.id = d.history_id) AS draft${p.keys}
              FROM ${subjectFrom("decisions")}
             WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    const names = await actorNames(ctx.tx, [
      ...new Set(found.items.flatMap((r) => [r.actor_id, r.on_behalf_of_actor_id ?? []].flat())),
    ]);
    const person = (id: string) => ({ id, name: names[id] ?? SOMEONE });
    return {
      next_cursor: found.next_cursor,
      ...head,
      items: found.items.map(({ actor_id, on_behalf_of_actor_id, ...row }) => ({
        ...row,
        decided_by: person(actor_id),
        on_behalf_of: on_behalf_of_actor_id ? person(on_behalf_of_actor_id) : null,
      })),
    };
  },
});
