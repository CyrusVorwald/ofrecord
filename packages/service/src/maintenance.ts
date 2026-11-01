import type { Db } from "@ofrecord/db";
import { sql } from "drizzle-orm";
import { startRenewals } from "./audit-package/renewal.ts";
import { purgeAbandonedUploads } from "./documents/files.ts";
import { purgeImports } from "./imports/purge.ts";
import { startDigests } from "./notifications/digest.ts";
import { noticeCeilingChanges } from "./organization/ceiling-seen.ts";
import type { MaintenanceTask } from "./registry/definition.ts";
import { startDisposals } from "./retention/disposal.ts";
import { rows, withSession } from "./session/index.ts";
import { idsOf, type PurgeBatch } from "./sql.ts";
import { endExpiredWaits } from "./webhooks/waits.ts";

/** An hour, the least time between two runs of a task that need not run each minute. */
const HOUR_MS = 3_600_000;

// How long maintenance keeps what it removes, in days, by the database clock (docs/security.md,
// Data handling; docs/data-model.md, Retention). Uploads, imports, renewals and disposals keep
// their own periods in their features.

/** A person's unsent words, after they last changed (wave 4). */
const UNSENT_KEEP_DAYS = 30;
/** A webhook's settled deliveries and their tries (owner, 2026-10-14). */
const DELIVERY_LOG_KEEP_DAYS = 30;
/** An App's token past its expiry, its last use long shown (static review B17). */
const APP_TOKEN_KEEP_DAYS = 30;
/** A session or an emailed link past its expiry. */
const EXPIRED_GRACE_DAYS = 1;

/**
 * The features' parts of each worker's maintenance run, in order, after the worker's own purges
 * (jobs/worker.ts): expired sessions, emailed links, App tokens a month past their expiry, webhook
 * deliveries last tried 30 days ago, OAuth refresh graces past their 30 seconds, expired uploads with the bytes of those never confirmed, import
 * drafts untouched for 30 days and applied imports' file copies once their Undo is over, unsent
 * words untouched for 30 days; then, once those purges have committed, callbacks' waits past their
 * expiry, each Organization told of a changed profile ceiling (A), the hourly daily-summary run, the
 * renewal of each Audit package's archive timestamp that is due, and the daily disposal. Made once
 * per worker, so the waits' hourly turn is that worker's own.
 */
export function maintenanceTasks(): readonly MaintenanceTask[] {
  /** When this worker last ended expired waits: once an hour is enough (`endExpiredWaits`). */
  let waitsEndedAt: number | undefined;
  return [
    { name: "sessions", purge: purgeExpired("sessions", EXPIRED_GRACE_DAYS) },
    { name: "magicLinks", purge: purgeExpired("magic_links", EXPIRED_GRACE_DAYS) },
    { name: "appTokens", purge: purgeExpired("installation_tokens", APP_TOKEN_KEEP_DAYS) },
    /** Webhook deliveries settled and last tried by then, with their tries (wave 5). */
    { name: "deliveries", purge: purgeDeliveryLog },
    /** A refresh's sealed pair, kept 30 seconds for its grace and then forgotten (runtime R1-7). */
    { name: "oauthGrace", run: (deps, signal) => purgeOauthGrace(deps.db, signal) },
    {
      name: "uploads",
      // Already bounded by its own limit; its storage deletes roll its batch back when one fails.
      run: (deps) =>
        withSession(deps.db, { worker: true }, (tx) =>
          purgeAbandonedUploads(tx, deps.ports.storage),
        ),
    },
    /** Import drafts untouched for 30 days, and applied imports' file copies once their Undo is over (wave 7). */
    { name: "imports", purge: purgeImports },
    /** A person's unsent words untouched for `UNSENT_KEEP_DAYS` (wave 4). */
    { name: "unsent", run: (deps, signal) => purgeUnsent(deps.db, signal) },
    {
      name: "waits",
      // A transaction per Organization, since the worker session cannot read callbacks; an address
      // kept up to an hour past its expiry is still forgotten once its wait is over (docs/security.md).
      run: async (deps, signal, onError) => {
        const now = deps.clock.now();
        if (waitsEndedAt !== undefined && now.getTime() - waitsEndedAt < HOUR_MS) return 0;
        waitsEndedAt = now.getTime();
        return endExpiredWaits(deps.db, now, onError, signal);
      },
    },
    // The ceilings are told after the purges commit, so no Organization's failure undoes them.
    {
      name: "ceilings",
      run: (deps, signal, onError) => noticeCeilingChanges(deps, onError, signal),
    },
    {
      name: "digests",
      run: (deps, signal, onError) => startDigests(deps, deps.clock.now(), onError, signal),
    },
    /** Audit packages whose archive timestamp is due for renewal, queued (wave 5 fix phase). */
    {
      name: "renewals",
      run: (deps, signal, onError) => startRenewals(deps.db, deps.clock.now(), onError, signal),
    },
    /** Organizations whose daily disposal was queued (wave 6, slice F). */
    {
      name: "disposals",
      run: (deps, signal, onError) => startDisposals(deps.db, deps.clock.now(), onError, signal),
    },
  ];
}

/**
 * Removes a person's unsent words `UNSENT_KEEP_DAYS` after they last changed, as the policy that
 * shows the worker such a row reads it. Each Organization's in its own session as its System
 * Actor: the hold check that passes a held row over judges only in a session of the row's
 * Organization, and an unbound purge removes nothing.
 */
async function purgeUnsent(
  db: Db,
  /** Ends the loop between Organizations once the worker stops (runtime audit R1-15). */
  signal?: AbortSignal,
): Promise<number> {
  // An editor's draft of a definition waits for its save or Discard, never a timer (AU-11).
  const stale = sql`updated_at < now() - make_interval(days => ${UNSENT_KEEP_DAYS}) AND place <> 'version'`;
  const due = await withSession(db, { worker: true }, (tx) =>
    rows<{ id: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.system_actor_id FROM organizations o
           WHERE o.id IN (SELECT organization_id FROM unsent_texts WHERE ${stale})
           ORDER BY o.id`,
    ),
  );
  let removed = 0;
  for (const o of due) {
    if (signal?.aborted) break;
    const session = { worker: true, organizationId: o.id, actorId: o.system_actor_id };
    removed += await withSession(db, session, async (tx) => {
      const deleted = await tx.execute(
        sql`DELETE FROM unsent_texts WHERE ${stale} AND organization_id = ${o.id}`,
      );
      return deleted.rowCount ?? 0;
    });
  }
  return removed;
}

/**
 * A webhook's delivery log is kept `DELIVERY_LOG_KEEP_DAYS`: each try made by then of a settled
 * delivery, then each settled delivery last tried by then with no try left, which row-level
 * security shows the worker alone. A delivery still being tried stays, with its tries.
 */
const deliveryKept = sql`now() - make_interval(days => ${DELIVERY_LOG_KEEP_DAYS})`;
const purgeDeliveryLog: PurgeBatch[] = [
  (limit) =>
    sql`DELETE FROM webhook_delivery_attempts WHERE id IN (${idsOf(
      "webhook_delivery_attempts",
      sql`created_at < ${deliveryKept}
          AND EXISTS (SELECT 1 FROM webhook_deliveries d
                       WHERE d.id = webhook_delivery_attempts.delivery_id AND d.status <> 'pending')`,
      "created_at",
      limit,
    )})`,
  (limit) =>
    sql`DELETE FROM webhook_deliveries WHERE id IN (${idsOf(
      "webhook_deliveries",
      sql`updated_at < ${deliveryKept} AND status <> 'pending'
          AND NOT EXISTS (SELECT 1 FROM webhook_delivery_attempts a WHERE a.delivery_id = webhook_deliveries.id)`,
      "updated_at",
      limit,
    )})`,
];

/** Rows of `table` expired `days` ago by the database clock, as the worker's policies judge them. */
const purgeExpired =
  (table: "magic_links" | "sessions" | "installation_tokens", days: number): PurgeBatch =>
  (limit) =>
    sql`DELETE FROM ${sql.identifier(table)} WHERE id IN (${idsOf(
      table,
      sql`expires_at < now() - make_interval(days => ${days})`,
      "expires_at",
      limit,
    )})`;

/**
 * Clears the grace of each OAuth connection whose 30 seconds have passed, by the database clock.
 * The worker finds the Organizations that hold one; each is cleared in a session of its own as its
 * System Actor, since the row a clearing leaves is no longer one the worker may read.
 */
async function purgeOauthGrace(db: Db, signal?: AbortSignal): Promise<number> {
  const over = sql`grace_until < now()`;
  const due = await withSession(db, { worker: true }, (tx) =>
    rows<{ id: string; system_actor_id: string }>(
      tx,
      sql`SELECT o.id, o.system_actor_id FROM organizations o
           WHERE o.id IN (SELECT organization_id FROM oauth_grants WHERE ${over})
           ORDER BY o.id`,
    ),
  );
  let cleared = 0;
  for (const o of due) {
    if (signal?.aborted) break;
    const session = { worker: true, organizationId: o.id, actorId: o.system_actor_id };
    cleared += await withSession(db, session, async (tx) => {
      const updated = await tx.execute(
        sql`UPDATE oauth_grants SET grace_hash = NULL, grace_answer = NULL, grace_until = NULL
             WHERE ${over} AND organization_id = ${o.id}`,
      );
      return updated.rowCount ?? 0;
    });
  }
  return cleared;
}
