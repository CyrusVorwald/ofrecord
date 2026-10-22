import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { loadCase } from "../cases/load-state.ts";
import { reevaluateAsSystem } from "../cases/reevaluate.ts";
import { defineJobKind } from "../jobs/define.ts";
import { caseFailure } from "../jobs/kinds/rebuild-projections.ts";
import { asSystem } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { createDelivery } from "../webhooks/deliveries.ts";
import { callbackBody } from "../webhooks/dispatch.ts";

/**
 * Uninstalling an App cancels what waits on it, visibly (ADR 0014, section 1; the Attio lesson,
 * where an uninstalled App left its runs waiting for ever). In the uninstall's own transaction: its
 * tokens end, its App Actor is disabled and its grants revoked, its webhooks are removed with what
 * waited to be sent, and each live callback is told once, by a signed final message, that its wait
 * was cancelled. Then each open Case with an Assignment waiting on the App is repaired in a job of
 * its own, under the Case's lock: a re-evaluation records that the App was uninstalled, and each of
 * those Assignments closes as cancelled; the Requirement waits on its escalation, or on no one,
 * which the Case says.
 */
export async function endInstallation(
  ctx: OperationContext,
  row: { id: string; actor_id: string; name: string; api_version: string },
): Promise<{ tokens: number; webhooks: number; callbacks: number; open_cases: number }> {
  await ctx.tx.execute(
    sql`UPDATE installations SET uninstalled_at = ${ctx.now}, uninstalled_by_actor_id = ${ctx.actor.id},
          pending_manifest = NULL, pending_at = NULL
         WHERE id = ${row.id}`,
  );
  const tokens = await rows<{ id: string }>(
    ctx.tx,
    sql`UPDATE installation_tokens SET revoked_at = ${ctx.now} WHERE installation_id = ${row.id} AND revoked_at IS NULL RETURNING id`,
  );
  await ctx.tx.execute(
    sql`UPDATE actor_grants SET revoked_at = ${ctx.now} WHERE actor_id = ${row.actor_id} AND revoked_at IS NULL`,
  );
  await ctx.tx.execute(sql`UPDATE actors SET disabled_at = ${ctx.now} WHERE id = ${row.actor_id}`);
  const webhooks = await rows<{ id: string }>(
    ctx.tx,
    sql`UPDATE webhooks SET deleted_at = ${ctx.now}, deleted_by_actor_id = ${ctx.actor.id}
         WHERE installation_id = ${row.id} AND deleted_at IS NULL RETURNING id`,
  );
  if (webhooks.length)
    await ctx.tx.execute(
      sql`UPDATE webhook_deliveries SET status = 'cancelled', next_attempt_at = NULL
           WHERE webhook_id IN (SELECT id FROM webhooks WHERE installation_id = ${row.id}) AND status = 'pending'`,
    );
  const scope = scopeOf(ctx);
  // The waits and the Cases may be in any Project, so the System reads and ends them.
  const { callbacks, cases } = await asSystem(ctx.tx, ctx.session, async (tx) => {
    const ended = await rows<{ id: string; case_id: string }>(
      tx,
      sql`UPDATE case_callbacks SET ended_at = ${ctx.now}, end_reason = 'uninstalled'
           WHERE installation_id = ${row.id} AND ended_at IS NULL RETURNING id, case_id`,
    );
    for (const c of ended)
      await createDelivery(
        tx,
        scope,
        { caseCallbackId: c.id },
        {
          eventId: null,
          body: callbackBody(
            { id: c.id, case_id: c.case_id, api_version: row.api_version },
            {
              id: uuidv7(),
              type: "case_callback.cancelled",
              at: ctx.now.toISOString(),
              eventType: null,
              reason: "uninstalled",
            },
          ),
        },
      );
    const open = await rows<{ case_id: string }>(
      tx,
      sql`SELECT DISTINCT case_id FROM assignments WHERE assignee_actor_id = ${row.actor_id} AND status = 'open' ORDER BY case_id`,
    );
    return { callbacks: ended.length, cases: open.map((o) => o.case_id) };
  });
  await uninstalledRepair.enqueueAll(
    ctx.tx,
    scope,
    cases.map((caseId) => ({ case_id: caseId, actor_id: row.actor_id, name: row.name })),
  );
  return {
    tokens: tokens.length,
    webhooks: webhooks.length,
    callbacks,
    open_cases: cases.length,
  };
}

/** One Case's repair after its App was uninstalled, as the System, under the Case's row lock. */
async function repairCase(
  ctx: OperationContext,
  input: { case_id: string; actor_id: string; name: string },
): Promise<void> {
  const loaded = await loadCase(ctx, { caseId: input.case_id, forUpdate: true });
  // The engine marks any re-evaluation carrying `uninstalled` as changed, so it is always recorded.
  await reevaluateAsSystem(ctx, loaded, {
    uninstalled: { actorId: input.actor_id, name: input.name },
  });
}

export const uninstalledRepair = defineJobKind({
  name: "app-uninstalled",
  payload: z.object({ case_id: z.string(), actor_id: z.string(), name: z.string() }),
  key: (p) => `app-uninstalled:${p.case_id}:${p.actor_id}`,
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await repairCase(ctx, job.payload);
  },
  failure: caseFailure,
});
