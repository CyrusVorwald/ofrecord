import { asks, requirementSpecOf } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { sql } from "drizzle-orm";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { implement } from "../registry/definition.ts";
import { actorFor } from "./actor.ts";
import { loadCases } from "./load-state.ts";

/**
 * What the caller returned that still waits for what they sent back (owner decision 2026-10-21;
 * docs/client/lists.md, My work): each requirement whose deadline a Return pauses, whose
 * latest Return the caller made, for themselves or for someone they decide for, on a case still
 * running, in every Project they can read. The paused deadline is the projection's, kept by every
 * command; each case is evaluated once for what it waits for.
 */
export const listReturned = implement(contracts.listReturned, {
  scope: "handler",
  async handler(ctx, input) {
    const me = ctx.actor.id;
    // A page of the paused steps; one no longer waiting is left out, so a page may be short.
    const { items: found, next_cursor } = await pagedRowsBy<{
      row_id: string;
      case_id: string;
      requirement_id: string;
      paused_at: Date;
    }>(
      ctx.tx,
      input,
      {
        name: contracts.listReturned.name,
        direction: "asc",
        keys: [
          instantKey(sql`cr.paused_at`),
          { ...idKey(sql`cr.id`), cursor: { field: "row_id" } },
        ],
      },
      (p) =>
        sql`SELECT cr.id AS row_id, cr.case_id, cr.requirement_id, cr.paused_at${p.keys}
              FROM case_requirements cr JOIN cases c ON c.id = cr.case_id
             WHERE cr.paused_at IS NOT NULL AND c.final_state IS NULL
               AND ${ctx.permissions.projectFilter("project.read", sql`c.project_id`)}
               AND (SELECT d.actor_id = ${me} OR d.on_behalf_of_actor_id = ${me} FROM decisions d
                     WHERE d.case_requirement_id = cr.id AND d.effect = 'returns'
                     ORDER BY d.occurred_at DESC, d.id DESC LIMIT 1)
               AND ${p.after}
             ${p.tail}`,
    );
    const loaded = await loadCases(
      ctx,
      found.map((r) => r.case_id),
    );
    const items = found.flatMap((r) => {
      const l = loaded.get(r.case_id);
      if (!l) return [];
      const asked = asks(l.state, ctx.now, actorFor(ctx, l.projectId)).get(r.requirement_id);
      if (!asked?.waiting) return [];
      const specOf = requirementSpecOf(l.state);
      // The latest Return it made, every Requirement it named: the requester's if any is a submission.
      const latest = l.state.changes.findLast(
        (c) => c.kind === "returned" && c.byRequirementId === r.requirement_id,
      );
      const decisionId = latest?.kind === "returned" ? latest.decisionId : undefined;
      const toRequester = l.state.changes.some(
        (c) =>
          c.kind === "returned" &&
          c.decisionId === decisionId &&
          specOf(c.requirementId)?.kind === "submission",
      );
      return [
        {
          case_id: r.case_id,
          project_id: l.projectId,
          case_number: l.row.number,
          case_title: l.title,
          process_name: l.processName,
          requirement_id: r.requirement_id,
          requirement_name: specOf(r.requirement_id)?.name ?? r.requirement_id,
          returned_at: r.paused_at.toISOString(),
          waiting: asked.waiting,
          waiting_on: toRequester ? ("requester" as const) : ("others" as const),
          due_sentence: asked.dueSentence,
        },
      ];
    });
    return { items, next_cursor };
  },
});
