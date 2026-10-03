import { sql } from "drizzle-orm";
import { z } from "zod";
import { repairProjections } from "../../cases/projections.ts";
import { scopeOf } from "../../scope.ts";
import { one, rows } from "../../session/index.ts";
import { uuidArray } from "../../sql.ts";
import { defineJobKind } from "../define.ts";

/** Projections rebuild on request, under the Case lock (cases/projections.ts). */
export const rebuildProjections = defineJobKind({
  name: "rebuild-projections",
  payload: z.object({ case_id: z.string() }),
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await (await repairProjections(ctx.tx, scopeOf(ctx), job.payload.case_id)).emit();
  },
  async failure(ctx, job) {
    const caseId = job.payload.case_id;
    const found = await one<{ number: number }>(
      ctx.tx,
      sql`SELECT number FROM cases WHERE id = ${caseId}`,
    );
    const n = found ? `Case ${found.number}` : "a case";
    return { title: `Status refresh failed: ${n}`, what: `refresh the status of ${n}`, caseId };
  },
});

/**
 * A Role grant or Member change re-projects the open Cases it touches (docs/data-model.md): every
 * open Case of the Projects covered, or of the Organization when `project_ids` is null, each in a
 * job of its own. No key on either kind: a pending or running job would swallow a change that
 * commits after it read the grants (DECISIONS.md), and a repeated repair changes nothing.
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
      ids === null
        ? sql`SELECT id FROM cases WHERE final_state IS NULL`
        : sql`SELECT id FROM cases WHERE final_state IS NULL AND project_id = ANY(${uuidArray(ids)})`,
    );
    for (const c of open) await rebuildProjections.enqueue(ctx.tx, scopeOf(ctx), { case_id: c.id });
  },
  async failure() {
    return {
      title: "Status refresh failed",
      what: "refresh who open cases ask after a role change",
    };
  },
});
