import { isPortError } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { currentEvidence } from "../cases/rows.ts";
import type { OutboundEvent } from "../events.ts";
import { defineJobKind } from "../jobs/define.ts";
import { activeGrants } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * Polling sources for changes (docs/documents.md, Sources: a polled etag where a provider offers no
 * notifications marks bound Versions stale). Every six hours, per Organization, the job asks each
 * source for the current version of every item whose Document's current Version came from it and
 * is bound to an open Case. A changed or missing item sets the Version's `source_changed_at` once,
 * which makes the Evidence stale, and each bound Evidence item gets a `document_version.stale`
 * event. An import starts the job, and binding a source-backed Version starts it again; the chain
 * goes on while a source-backed Version is bound to an open Case, and stops otherwise; a run that
 * fails for good schedules the next slot too. A
 * run takes at most `SOURCE_CHECK_BATCH` Versions and continues at once from where it stopped when
 * there are more.
 */
export const SOURCE_CHECK_JOB = "check-source-versions";
export const SOURCE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const SOURCE_CHECK_BATCH = 500;

/** The start of the next six-hour slot after `now`, in UTC. */
export const nextSourceCheckAt = (now: Date): Date =>
  new Date((Math.floor(now.getTime() / SOURCE_CHECK_INTERVAL_MS) + 1) * SOURCE_CHECK_INTERVAL_MS);

/** Enqueues the next check for the scope's Organization; one per slot, however often it is asked. */
export async function scheduleSourceCheck(tx: Tx, scope: Scope, after?: string): Promise<void> {
  await checkSourceVersions.enqueue(tx, scope, after ? { after } : {}, {
    runAt: after ? scope.now : nextSourceCheckAt(scope.now),
  });
}

/**
 * A Version the check asks about, under `v` joined as its Document `d`'s current Version: from a
 * source, not yet changed there, and bound as current Evidence to an open Case. The run selects by
 * it and the chain goes on only while one is left. `watched` reads the Versions from their partial
 * index in id order and each Document by its key, so a run never scans the Organization's documents.
 */
const watched = sql`document_versions v JOIN documents d ON d.id = v.document_id AND d.current_version_id = v.id`;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

const candidate = sql`v.source <> 'upload' AND v.source_changed_at IS NULL
  AND EXISTS (
        SELECT 1 FROM evidence e JOIN cases c ON c.id = e.case_id
         WHERE e.document_version_id = v.id AND c.final_state IS NULL AND ${currentEvidence})`;

interface Candidate {
  id: string;
  document_id: string;
  source: string;
  source_item_id: string;
  source_version: string;
  source_account: string;
}

/**
 * The job asks every source outside any transaction, so no lock and no transaction is held across
 * a network call: one transaction reads the candidates, the sources are asked, and one more marks
 * the changed Versions and emits their events together at its end. The marking locks the Versions,
 * then their Documents, the order processing and binding take, and reads its instant after both
 * locks, since a package holds a share lock on the Documents its Evidence names.
 */
export const checkSourceVersions = defineJobKind({
  name: SOURCE_CHECK_JOB,
  payload: z.object({ after: z.string().optional() }),
  /** One per slot, however often it is asked; a continuation is keyed by where it goes on from. */
  key: (p, scope) =>
    `${SOURCE_CHECK_JOB}:${nextSourceCheckAt(scope.now).toISOString()}${p.after ? `:${p.after}` : ""}`,
  maxAttempts: 3,
  leaseSeconds: 600,
  async perform(job, worker) {
    const after = job.payload.after ?? null;
    const { candidates, sources } = await worker.transaction(async (ctx) => ({
      candidates: await rows<Candidate>(
        ctx.tx,
        sql`SELECT v.id, v.document_id, v.source, v.source_item_id, v.source_version, v.source_account
              FROM ${watched}
             WHERE ${candidate} AND v.id > ${after ?? NIL_UUID}::uuid
             ORDER BY v.id
             LIMIT ${SOURCE_CHECK_BATCH}`,
      ),
      sources: ctx.ports.documentSources,
    }));
    const changed: Candidate[] = [];
    for (const version of candidates) {
      const source = sources[version.source];
      // A source this deployment no longer has cannot be asked; the Version is left as it is.
      if (!source) continue;
      let head: { version: string } | null;
      try {
        head = await source.head({
          account: version.source_account,
          itemId: version.source_item_id,
        });
      } catch (error) {
        // A source that is away is asked again at the next run.
        if (isPortError(error)) continue;
        throw error;
      }
      if (head?.version !== version.source_version) changed.push(version);
    }
    await worker.transaction(async (ctx) => {
      await markSourceChanged(ctx, changed);
      const scope = scopeOf(ctx);
      const last = candidates.at(-1);
      if (candidates.length === SOURCE_CHECK_BATCH && last) {
        await scheduleSourceCheck(ctx.tx, scope, last.id);
        return;
      }
      const remaining = await one<{ id: string }>(
        ctx.tx,
        sql`SELECT v.id FROM ${watched} WHERE ${candidate} LIMIT 1`,
      );
      if (remaining) await scheduleSourceCheck(ctx.tx, scope);
    });
  },
  /**
   * A run that ran out of attempts still schedules the next slot, so one bad run never ends the
   * polling for good; the next run stops the chain itself when nothing is left to check.
   */
  async onFailed(ctx) {
    await scheduleSourceCheck(ctx.tx, scopeOf(ctx));
  },
  /** No Case and no one person: those who manage the Organization's definitions are told. */
  async failure(ctx) {
    const managers = await rows<{ actor_id: string }>(
      ctx.tx,
      sql`SELECT DISTINCT g.actor_id FROM ${activeGrants}
           WHERE 'org.definitions.manage' = ANY(g.permissions) AND g.project_id IS NULL`,
    );
    return {
      title: "Source watch failed",
      what: "look for changes to documents at their source",
      ownerActorIds: managers.map((m) => m.actor_id),
      projectId: null,
    };
  },
});

/**
 * Records each change once and tells every open Case that binds a changed Version, in one set of
 * events. A Version another run marked meanwhile is left alone, and so is one that stopped being
 * its Document's current Version, whose Evidence was already told of the newer one.
 */
async function markSourceChanged(ctx: OperationContext, versions: Candidate[]): Promise<void> {
  if (versions.length === 0) return;
  const locked = await rows<{ id: string; document_id: string }>(
    ctx.tx,
    sql`SELECT id, document_id FROM document_versions
         WHERE id = ANY(${uuidArray(versions.map((v) => v.id))}) AND source_changed_at IS NULL
         ORDER BY id FOR UPDATE`,
  );
  if (locked.length === 0) return;
  const documents = await rows<{ current_version_id: string | null }>(
    ctx.tx,
    sql`SELECT current_version_id FROM documents WHERE id = ANY(${uuidArray([...new Set(locked.map((v) => v.document_id))])})
         ORDER BY id FOR UPDATE`,
  );
  const current = new Set(documents.map((d) => d.current_version_id));
  const still = locked.filter((v) => current.has(v.id));
  if (still.length === 0) return;
  const changedAt = ctx.clock.now();
  const ids = uuidArray(still.map((v) => v.id));
  await ctx.tx.execute(
    sql`UPDATE document_versions SET source_changed_at = ${changedAt} WHERE id = ANY(${ids})`,
  );
  const bound = await rows<{
    id: string;
    case_id: string;
    project_id: string;
    document_version_id: string;
    document_id: string;
  }>(
    ctx.tx,
    sql`SELECT e.id, e.case_id, c.project_id, e.document_version_id, v.document_id
          FROM evidence e JOIN cases c ON c.id = e.case_id
          JOIN document_versions v ON v.id = e.document_version_id
         WHERE e.document_version_id = ANY(${ids}) AND c.final_state IS NULL
           AND ${currentEvidence}
         ORDER BY e.document_version_id, e.id`,
  );
  ctx.emit(
    bound.map((e) => ({
      ...staleEvent(e, e.document_id, e.document_version_id, "source_changed"),
      at: changedAt,
    })),
  );
}

/** One bound Evidence item that became stale, as its event says it. */
export function staleEvent(
  evidence: { id: string; case_id: string; project_id: string; document_version_id: string },
  documentId: string,
  currentVersionId: string,
  reason: "newer_version" | "source_changed",
): OutboundEvent {
  return {
    type: "document_version.stale",
    subjectId: evidence.document_version_id,
    // The event names the Case, so it carries the Case's Project, not the Document's.
    projectId: evidence.project_id,
    caseId: evidence.case_id,
    payload: {
      evidence_id: evidence.id,
      case_id: evidence.case_id,
      document_id: documentId,
      document_version_id: evidence.document_version_id,
      current_version_id: currentVersionId,
      reason,
    },
  };
}
