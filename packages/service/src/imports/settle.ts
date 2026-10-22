import { type Fact, jobFailure } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import { afterRecordChange } from "../records/index.ts";
import { one } from "../session/index.ts";

/**
 * An applied import's outside effects, once its Undo can no longer come (wave 7, OR-7): the
 * `record.created` and `record.updated` events the change feed, webhooks, and View subscriptions
 * hear, and the open cases of the records it changed evaluated again, which may open assignments
 * and send notices. They wait out the window, as a revoke's re-routing waits out its Undo
 * (`REVOKE_HOLD_MS`), so an import undone in time has sent nothing. An undone import is only
 * marked settled. Runs once: `settled_at` is set in the same transaction.
 */
export const settleImport = defineJobKind({
  name: "settle-import",
  payload: z.object({ import_id: z.string() }),
  key: (p) => `settle-import:${p.import_id}`,
  maxAttempts: 5,
  leaseSeconds: 120,
  async handler(ctx, job) {
    const found = await one<{
      id: string;
      project_id: string | null;
      object_id: string;
      status: string;
      applied_at: Date;
      outcome: {
        rows: { outcome: string; record_id: string | null }[];
        changed: Record<string, Record<string, Fact>>;
      };
    }>(
      ctx.tx,
      sql`SELECT id, project_id, object_id, status, applied_at, outcome FROM import_jobs
           WHERE id = ${job.payload.import_id} AND settled_at IS NULL FOR UPDATE`,
    );
    if (!found) return;
    if (found.status === "applied") {
      const { rows, changed } = found.outcome;
      const event = (type: "record.created" | "record.updated", recordId: string) => ({
        type,
        subjectId: recordId,
        projectId: found.project_id,
        payload: {
          record_id: recordId,
          object_id: found.object_id,
          ...(type === "record.updated"
            ? { attributes: Object.keys(changed[recordId] ?? {}) }
            : {}),
        },
        at: found.applied_at,
      });
      ctx.emit([
        ...rows.flatMap((r) =>
          r.outcome === "create" && r.record_id ? [event("record.created", r.record_id)] : [],
        ),
        ...Object.keys(changed).map((id) => event("record.updated", id)),
      ]);
      for (const [recordId, previous] of Object.entries(changed))
        await afterRecordChange(ctx, recordId, previous);
    }
    await ctx.tx.execute(
      sql`UPDATE import_jobs SET settled_at = ${ctx.now} WHERE id = ${found.id}`,
    );
  },
  /** Raised to whoever applied it: their records stay unannounced until it runs. */
  async failure(ctx, job) {
    const found = await one<{ file_name: string; by: string | null; project_id: string | null }>(
      ctx.tx,
      sql`SELECT file_name, applied_by_actor_id AS by, project_id FROM import_jobs WHERE id = ${job.payload.import_id}`,
    );
    return {
      title: jobFailure.name("Import", found?.file_name),
      what: `share the records imported from ${found?.file_name ?? "a file"} with the organization's other systems`,
      ownerActorIds: found?.by ? [found.by] : [],
      projectId: found?.project_id ?? null,
    };
  },
});
