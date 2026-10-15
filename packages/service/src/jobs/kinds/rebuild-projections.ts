import { createHash } from "node:crypto";
import { caseLabel, jobFailure } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { repairProjections } from "../../cases/projections.ts";
import { reevaluateCase as reevaluate } from "../../cases/reevaluate.ts";
import type { OperationContext } from "../../registry/definition.ts";
import { type Scope, scopeOf } from "../../scope.ts";
import { one, rows, type Tx } from "../../session/index.ts";
import { uuidArray } from "../../sql.ts";
import { defineJobKind } from "../define.ts";
import { PRIORITY } from "../queue.ts";

/** What a job about one Case was for, raised by its number when it runs out of attempts. */
export async function caseFailure(ctx: OperationContext, job: { payload: { case_id: string } }) {
  const caseId = job.payload.case_id;
  const found = await one<{ number: number }>(
    ctx.tx,
    sql`SELECT number FROM cases WHERE id = ${caseId}`,
  );
  const n = found ? caseLabel(found.number) : "a case";
  return {
    title: jobFailure.name("Status refresh", n),
    what: `refresh the status of ${n}`,
    caseId,
  };
}

/**
 * Projections rebuild on request, under the Case lock (cases/projections.ts), in the background: one
 * waiting repair per Case, since it reads the grants and the Case when it runs; a change while one
 * runs, which read them before it, queues another behind it (`keyMode: "waiting"`).
 */
export const rebuildProjections = defineJobKind({
  name: "rebuild-projections",
  payload: z.object({ case_id: z.string() }),
  key: (p) => `rebuild-projections:${p.case_id}`,
  keyMode: "waiting",
  priority: PRIORITY.background,
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await repairProjections(ctx, scopeOf(ctx), job.payload.case_id);
  },
  failure: caseFailure,
});

/**
 * Repairs, each in a job, every open Case whose Record or own value holds a current reference to
 * the Record: a renamed Record's referencing Cases, which it titles again, and a Party's, whose
 * people changed.
 */
export async function rebuildCasesReferencing(tx: Tx, scope: Scope, recordId: string) {
  const open = await rows<{ id: string }>(
    tx,
    sql`SELECT DISTINCT c.id FROM cases c
          JOIN attribute_values v ON (v.record_id = c.record_id OR v.case_id = c.id) AND v.active_until IS NULL
         WHERE c.final_state IS NULL AND v.reference_record_id = ${recordId} ORDER BY c.id`,
  );
  await rebuildProjections.enqueueAll(
    tx,
    scope,
    open.map((c) => ({ case_id: c.id })),
  );
}

const literal = z.union([z.string(), z.number(), z.boolean()]);

/**
 * A Record's change re-evaluates each of its open Cases in a job of its own (cases/reevaluate.ts),
 * carrying the changed Attributes' values before the change. No key, as for a repair: a pending job
 * would swallow a change that commits after it read the values. With none changed it is an opening
 * day's wake-up call (2), keyed by its instant where it is enqueued (cases/persist.ts).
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
 * job of its own, written in one statement, in the background. Both kinds merge only waiting work
 * (DECISIONS.md, "Repairs merge while they wait"): a job not yet run reads the grants when it runs,
 * so a burst of changes queues one; one already running read them before, so a change then queues
 * another behind it.
 */
export const reprojectOpenCases = defineJobKind({
  name: "reproject-open-cases",
  payload: z.object({ project_ids: z.array(z.string()).nullable() }),
  key: (p) =>
    `reproject-open-cases:${
      p.project_ids === null
        ? "all"
        : createHash("sha256")
            .update([...p.project_ids].sort().join(","))
            .digest("hex")
    }`,
  keyMode: "waiting",
  priority: PRIORITY.background,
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
      title: jobFailure.name("Status refresh"),
      what: "refresh who open cases ask after a role change",
    };
  },
});
