import { sql } from "drizzle-orm";
import { z } from "zod";
import { syncDeadlines } from "../../cases/deadline-sync.ts";
import { repairProjections } from "../../cases/projections.ts";
import { reevaluateCase as reevaluate } from "../../cases/reevaluate.ts";
import type { OperationContext } from "../../registry/definition.ts";
import { scopeOf } from "../../scope.ts";
import { one, rows } from "../../session/index.ts";
import { uuidArray } from "../../sql.ts";
import { defineJobKind } from "../define.ts";

/** What a job about one Case was for, raised by its number when it runs out of attempts. */
async function caseFailure(ctx: OperationContext, job: { payload: { case_id: string } }) {
  const caseId = job.payload.case_id;
  const found = await one<{ number: number }>(
    ctx.tx,
    sql`SELECT number FROM cases WHERE id = ${caseId}`,
  );
  const n = found ? `Case ${found.number}` : "a case";
  return { title: `Status refresh failed: ${n}`, what: `refresh the status of ${n}`, caseId };
}

/**
 * Projections rebuild on request, under the Case lock (cases/projections.ts), and the stored
 * deadlines follow the evaluation, which a change of the Organization's calendar moves.
 */
export const rebuildProjections = defineJobKind({
  name: "rebuild-projections",
  payload: z.object({ case_id: z.string() }),
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await repairProjections(ctx, scopeOf(ctx), job.payload.case_id);
    await syncDeadlines(ctx, scopeOf(ctx), job.payload.case_id);
  },
  failure: caseFailure,
});

const literal = z.union([z.string(), z.number(), z.boolean()]);

/**
 * A Record's change re-evaluates each of its open Cases in a job of its own (cases/reevaluate.ts),
 * carrying the changed Attributes' values before the change. No key, as for a repair: a pending job
 * would swallow a change that commits after it read the values.
 */
export const reevaluateCase = defineJobKind({
  name: "reevaluate-case",
  payload: z.object({
    case_id: z.string(),
    changed: z.array(z.tuple([z.string(), z.union([literal, z.null(), z.array(literal)])])),
  }),
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await reevaluate(ctx, job.payload.case_id, job.payload.changed);
  },
  failure: caseFailure,
});

/**
 * A Role grant or Member change re-projects the open Cases it touches (docs/data-model.md): every
 * open Case of the Projects covered, or of the Organization when `project_ids` is null, each in a
 * job of its own, written in one statement. No key on either kind: a pending or running job would
 * swallow a change that commits after it read the grants (DECISIONS.md), and a repeated repair
 * changes nothing.
 */
export const reprojectOpenCases = defineJobKind({
  name: "reproject-open-cases",
  payload: z.object({ project_ids: z.array(z.string()).nullable() }),
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    const ids = job.payload.project_ids;
    const open = await rows<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM cases WHERE final_state IS NULL
           ${ids === null ? sql`` : sql`AND project_id = ANY(${uuidArray(ids)})`} ORDER BY id`,
    );
    await rebuildProjections.enqueueAll(
      ctx.tx,
      scopeOf(ctx),
      open.map((c) => ({ case_id: c.id })),
    );
  },
  async failure() {
    return {
      title: "Status refresh failed",
      what: "refresh who open cases ask after a role change",
    };
  },
});
