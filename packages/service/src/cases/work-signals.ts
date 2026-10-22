import { inboxNoticeKinds } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { sql } from "drizzle-orm";
import { checkCountsOf } from "../checks/case-checks.ts";
import { implement } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { loadCases } from "./load-state.ts";
import { assignmentOpenedAt } from "./rows.ts";

/**
 * What My work marks on the caller's assignment rows (wave 7, IW-3, OWN-1): what each case's Checks
 * found, from the stored runs and pending jobs alone (`checkCountsOf`, one read for the cases), and
 * when the row last changed for the caller, the later of its opening and the newest notice about
 * its case that reached them. Only assignments of Projects the caller reads are named.
 */
export const listWorkSignals = implement(contracts.listWorkSignals, {
  scope: "handler",
  async handler(ctx, input) {
    if (input.assignment_ids.length === 0) return { signals: {} };
    const found = await rows<{
      id: string;
      case_id: string;
      requirement_id: string;
      changed_at: Date;
    }>(
      ctx.tx,
      sql`SELECT a.id, a.case_id, cr.requirement_id,
                 GREATEST(${assignmentOpenedAt}, (SELECT max(n.created_at) FROM notifications n
                   WHERE n.actor_id = ${ctx.actor.id} AND n.case_id = a.case_id
                     AND n.kind = ANY(${textArray([...inboxNoticeKinds])}))) AS changed_at
            FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
           WHERE a.id = ANY(${uuidArray(input.assignment_ids)})
             AND ${ctx.permissions.projectFilter("project.read", sql`a.project_id`)}`,
    );
    const loaded = await loadCases(
      ctx,
      found.map((a) => a.case_id),
    );
    const checks = await checkCountsOf(
      ctx,
      new Map([...loaded.values()].map((l) => [l.row.id, l.state.definition])),
    );
    return {
      signals: Object.fromEntries(
        found.map((a) => [
          a.id,
          {
            checks: checks(a.case_id, a.requirement_id),
            changed_at: new Date(a.changed_at).toISOString(),
          },
        ]),
      ),
    };
  },
});
