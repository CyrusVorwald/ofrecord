import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { cleanError, databaseCode, isServiceError, ServiceError } from "../errors.ts";
import { EVENTS_CHANNEL, type EventNotification, type OutboundEvent } from "../events.ts";
import {
  type EffectivePermissions,
  effectivePermissions,
  systemPermissions,
} from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "./definition.ts";

interface ContextOptions {
  /** The Actor's permissions; resolved from the caller's grants in the transaction when absent. */
  permissions?: EffectivePermissions;
  /** What an `after_commit_failed` or `rollback_failed` audit names as its subject; the error joins the detail. */
  auditSubject: { kind: "operation" | "job"; id?: string; detail: Record<string, unknown> };
  /**
   * A request (`runAs`): maps an unforeseen unique violation to a conflict and runs a ServiceError's
   * own after-rollback work.
   */
  asRequest?: boolean;
  /** The instant the context carries; the clock's when absent. */
  now?: Date;
}

/**
 * Runs `fn` in one transaction as the caller, with the context a handler receives: its
 * permissions, the ports, after-commit and rollback work, and the events it queues, which are the
 * transaction's last statement. After-commit work runs once the transaction holds; when the
 * transaction fails, the rollback work runs and the error is thrown on. A failure of either is
 * audited, as `after_commit_failed` or `rollback_failed`, so nothing fails silently
 * (docs/product-principles.md, 2). Requests (`runAs`), jobs, and the emailed page's reads all run
 * here.
 */
export async function runInContext<T>(
  deps: ServiceDeps,
  caller: CallerContext,
  options: ContextOptions,
  fn: (ctx: OperationContext) => Promise<T>,
): Promise<T> {
  const now = options.now ?? deps.clock.now();
  const afterCommit: (() => Promise<void>)[] = [];
  const onRollback: (() => Promise<void>)[] = [];
  const events: OutboundEvent[] = [];
  let result: T;
  try {
    result = await withSession(deps.db, caller.session, async (tx) => {
      const permissions =
        options.permissions ??
        (caller.actor.kind === "system"
          ? systemPermissions()
          : await effectivePermissions(tx, caller.actor.id));
      const out = await fn({
        ...caller,
        tx,
        now,
        clock: deps.clock,
        ports: deps.ports,
        publicUrl: deps.publicUrl,
        permissions,
        require: permissions.require,
        afterCommit: (work) => afterCommit.push(work),
        onRollback: (work) => onRollback.push(work),
        emit: (queued) => events.push(...queued),
      });
      await writeEvents(
        tx,
        { organizationId: caller.session.organizationId, actorId: caller.actor.id, now },
        events,
      );
      return out;
    }).catch((error: unknown) => {
      throw options.asRequest ? translateDatabaseError(error) : error;
    });
  } catch (error) {
    for (const work of onRollback) {
      await work().catch((cause: unknown) =>
        recordFailure(deps, caller, options, "rollback_failed", cause),
      );
    }
    if (options.asRequest && isServiceError(error) && error.afterRollback) {
      await error.afterRollback((session, work) => withSession(deps.db, session, work));
    }
    throw error;
  }
  for (const work of afterCommit) {
    await work().catch((cause: unknown) =>
      recordFailure(deps, caller, options, "after_commit_failed", cause),
    );
  }
  return result;
}

/** Runs `fn` in a savepoint; the events it queues join the transaction's only if the savepoint holds. */
export async function inSavepoint<T>(
  ctx: OperationContext,
  fn: (inner: OperationContext) => Promise<T>,
): Promise<T> {
  const events: OutboundEvent[] = [];
  const out = await ctx.tx.transaction((tx) =>
    fn({ ...ctx, tx, emit: (queued) => events.push(...queued) }),
  );
  ctx.emit(events);
  return out;
}

/**
 * Writes the queued events and announces the last on commit. Each takes its `sequence` from the
 * table's identity while this transaction holds the Organization's events lock, which it keeps
 * until commit, so within an Organization sequences rise in commit order and a stream that has read
 * sequence N has read every committed event below it. Ids stay UUIDv7 and play no part in the
 * order. It is the transaction's last statement, so the lock is held only for these inserts.
 */
async function writeEvents(tx: Tx, scope: Scope, events: readonly OutboundEvent[]): Promise<void> {
  if (events.length === 0) return;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`events:${scope.organizationId}`}))`,
  );
  let lastSequence = 0;
  for (const e of events) {
    const [written] = await rows<{ sequence: string }>(
      tx,
      sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${scope.organizationId}, ${e.projectId}, ${e.type}, ${e.subjectId}, ${e.caseId ?? null}, ${jsonb(e.payload)}, ${e.at ?? scope.now}, ${scope.actorId})
          RETURNING sequence`,
    );
    lastSequence = Number(written?.sequence);
  }
  const notification: EventNotification = {
    organization_id: scope.organizationId,
    last_sequence: lastSequence,
  };
  await tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notification)})`);
}

/**
 * After-commit work that fails, such as deleting duplicate bytes from storage, and rollback work
 * that fails, such as removing bytes a rolled-back upload stored, are written to the audit log
 * where an Admin sees them.
 */
async function recordFailure(
  deps: ServiceDeps,
  caller: CallerContext,
  options: ContextOptions,
  kind: "after_commit_failed" | "rollback_failed",
  error: unknown,
): Promise<void> {
  const { kind: subjectKind, id, detail } = options.auditSubject;
  await withSession(deps.db, caller.session, (tx) =>
    audit(
      tx,
      {
        organizationId: caller.session.organizationId,
        actorId: caller.actor.id,
        now: deps.clock.now(),
      },
      {
        kind,
        actorId: caller.actor.id,
        channel: caller.channel,
        subjectKind,
        ...(id ? { subjectId: id } : {}),
        detail: { ...detail, error: cleanError(error) },
      },
    ),
  ).catch((auditError: unknown) =>
    console.error(`${kind} could not be audited`, cleanError(error), auditError),
  );
}

/**
 * A unique violation the handler did not foresee is a conflict, not a crash; a value the database
 * cannot read as its column's type, such as an id that is not a UUID, or an instant outside the
 * range it holds, or a NUL character, which text and jsonb cannot hold, on a path outside the
 * registry's own refusal of one, is a request that is not valid.
 */
export function translateDatabaseError(error: unknown): unknown {
  const code = databaseCode(error);
  if (code === "23505") return new ServiceError("conflict", "That already exists.");
  if (code === "22P02" || code === "22008" || code === "22021" || code === "22P05") {
    return new ServiceError("invalid", "The request is not valid.");
  }
  return error;
}
