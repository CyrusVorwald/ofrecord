import { startRenewals } from "./audit-package/renewal.ts";
import { purgeAbandonedUploads } from "./documents/files.ts";
import { purgeImports } from "./imports/purge.ts";
import { startDigests } from "./notifications/digest.ts";
import { noticeCeilingChanges } from "./organization/ceiling-seen.ts";
import type { MaintenanceTask } from "./registry/definition.ts";
import { startDisposals } from "./retention/disposal.ts";
import { withSession } from "./session/index.ts";
import { purgeDeliveryLog, purgeExpired, purgeUnsent } from "./sql.ts";
import { endExpiredWaits } from "./webhooks/waits.ts";

/** An hour, the least time between two runs of a task that need not run each minute. */
const HOUR_MS = 3_600_000;

/**
 * The features' parts of each worker's maintenance run, in order, after the worker's own purges
 * (jobs/worker.ts): expired sessions, emailed links, App tokens a month past their expiry, webhook
 * deliveries last tried 30 days ago, expired uploads with the bytes of those never confirmed, import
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
    { name: "sessions", purge: purgeExpired("sessions") },
    { name: "magicLinks", purge: purgeExpired("magic_links") },
    // An App's token a month after it expired, its last use long shown (static review B17).
    { name: "appTokens", purge: purgeExpired("installation_tokens", 30) },
    /** Webhook deliveries settled and last tried 30 days ago, with their tries (wave 5). */
    { name: "deliveries", purge: purgeDeliveryLog },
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
    /** A person's unsent words untouched for 30 days (wave 4). */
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
