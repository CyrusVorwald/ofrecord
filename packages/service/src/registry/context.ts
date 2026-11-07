import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import {
  busyDatabase,
  cleanError,
  databaseCode,
  isServiceError,
  notPermitted,
  refusedByDatabase,
  ServiceError,
} from "../errors.ts";
import { EVENTS_CHANNEL, type EventNotification, type OutboundEvent } from "../events.ts";
import {
  asActor,
  type EffectivePermissions,
  effectivePermissions,
  systemActorOf,
  systemPermissions,
} from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { jsonb, lockTx } from "../sql.ts";
import type {
  CallerContext,
  CallerPermissions,
  EventChange,
  EventFollower,
  OperationContext,
  ServiceDeps,
} from "./definition.ts";

interface ContextOptions<T> {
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
  /** Reads only, in one snapshot (`withSession`'s `snapshot`): an export's pages. */
  snapshot?: boolean;
  /**
   * The transaction's last work, after its events are written, with the handler's result and the
   * last event sequence it wrote (null when it wrote none): a request stores its answer here, so a
   * replay carries the sync id the events gave it (ADR 0011). It may queue no event: one would be
   * written nowhere, so `emit` throws once the events are written.
   */
  settle?: (ctx: OperationContext, result: T, lastSequence: number | null) => Promise<void>;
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
  options: ContextOptions<T>,
  fn: (ctx: OperationContext) => Promise<T>,
): Promise<T> {
  const now = options.now ?? deps.clock.now();
  const afterCommit: (() => Promise<void>)[] = [];
  const onRollback: (() => Promise<void>)[] = [];
  const events: OutboundEvent[] = [];
  let written = false;
  let result: T;
  try {
    result = await withSession(
      deps.db,
      caller.session,
      async (tx) => {
        const permissions = recorded(
          options.permissions ??
            (caller.actor.kind === "system"
              ? systemPermissions()
              : await effectivePermissions(tx, caller.actor.id)),
          caller.actor.id,
        );
        const ctx: OperationContext = {
          ...caller,
          tx,
          now,
          clock: deps.clock,
          ports: deps.ports,
          defaults: deps.defaults,
          publicUrl: deps.publicUrl,
          release: deps.release,
          ...(deps.capture && { capture: deps.capture }),
          permissions,
          require: permissions.require,
          afterCommit: (work) => afterCommit.push(work),
          onRollback: (work) => onRollback.push(work),
          emit: (queued) => {
            // Events are the transaction's last statement: one queued after they were written
            // would be lost silently, so it is a fault of the code that queued it.
            if (written)
              throw new Error("An event was queued after the transaction's events were written.");
            events.push(...queued);
          },
        };
        const out = await fn(ctx);
        written = true;
        const lastSequence = await writeEvents(
          tx,
          { organizationId: caller.session.organizationId, actorId: caller.actor.id, now },
          events,
          deps.followers,
        );
        await options.settle?.(ctx, out, lastSequence);
        return out;
      },
      options.snapshot ? { snapshot: true } : {},
    ).catch((error: unknown) => {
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
  const { kind, detail } = options.auditSubject;
  deps.observeEvents?.({ kind, name: String(detail.operation ?? detail.kind) }, events.length);
  for (const work of afterCommit) {
    await work().catch((cause: unknown) =>
      recordFailure(deps, caller, options, "after_commit_failed", cause),
    );
  }
  return result;
}

/**
 * The caller's permissions with every decision recorded (`CallerPermissions`): what the registry's
 * check-ran guard reads after a `handler`-scoped operation's handler (`execute.ts`).
 */
export function recorded(permissions: EffectivePermissions, actorId: string): CallerPermissions {
  let decided = false;
  const decide = <T>(answer: T): T => {
    decided = true;
    return answer;
  };
  return {
    organization: permissions.organization,
    project: permissions.project,
    projectFilter: permissions.projectFilter,
    projects: permissions.projects,
    require: (permission, projectId) => decide(permissions.require(permission, projectId)),
    requireOn: (projectId, access) => decide(permissions.requireOn(projectId, access)),
    holds: (permission, projectId) =>
      decide(
        (projectId === null ? permissions.organization : permissions.project(projectId)).has(
          permission,
        ),
      ),
    holdsAnywhere: (permission) =>
      decide(
        permissions.organization.has(permission) ||
          Object.values(permissions.projects()).some((held) => held.includes(permission)),
      ),
    owns: (id) => id === actorId && decide(true),
    get decided() {
      return decided;
    },
  };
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
 * order. It is the transaction's last statement, so the lock is held only for these inserts, and
 * answers the last sequence it wrote, the request's sync id (ADR 0011).
 */
export async function writeEvents(
  tx: Tx,
  scope: Scope,
  events: readonly OutboundEvent[],
  followers: readonly EventFollower[],
): Promise<number | null> {
  if (events.length === 0) return null;
  const change: EventChange = {
    caseIds: [...new Set(events.flatMap((e) => (e.caseId ? [e.caseId] : [])))],
    recordIds: [
      ...new Set(events.flatMap((e) => (e.type.startsWith("record.") ? [e.subjectId] : []))),
    ],
    deliverable: events.some((e) => !("delivery_id" in (e.payload ?? {}))),
  };
  const asked = followers.flatMap((follower) => {
    const wanted = follower.wanted(change);
    return wanted ? [{ follower, wanted }] : [];
  });
  // Read once, before the lock, so only the inserts are made while it is held.
  const system =
    asked.length > 0 || events.some((e) => e.system)
      ? await systemActorOf(tx, scope.organizationId)
      : undefined;
  // The followers' work (webhooks' dispatch, Views' judgement) is queued before the lock too, each
  // asked in one statement read as the System, which reads what the writer may not.
  if (asked.length > 0) {
    if (!system) throw new Error("The organization has no system actor.");
    const found = await asActor(tx, system.id, (sys) =>
      one<Record<string, boolean>>(
        sys,
        sql`SELECT ${sql.join(
          asked.map(({ wanted }, i) => sql`(${wanted}) AS ${sql.raw(`f${i}`)}`),
          sql`, `,
        )}`,
      ),
    );
    for (const [i, { follower }] of asked.entries())
      if (found?.[`f${i}`]) await follower.queue(tx, scope, change);
  }
  await lockTx(tx, "events", scope.organizationId);
  const lastSequence = await insertEvents(tx, scope, events, system?.id);
  const notification: EventNotification = {
    organization_id: scope.organizationId,
    last_sequence: lastSequence,
  };
  await tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notification)})`);
  return lastSequence;
}

/**
 * Inserts `events` in their order, each run of events by one author (the System, or the writer)
 * one statement, so a bulk write holds the events lock for milliseconds, not one round trip an
 * event (records-lists R3-S1); answers the last sequence written.
 */
async function insertEvents(
  tx: Tx,
  scope: Scope,
  events: readonly OutboundEvent[],
  systemId: string | undefined,
): Promise<number> {
  const runs: { system: boolean; events: OutboundEvent[] }[] = [];
  for (const e of events) {
    const bySystem = !!(e.system && systemId);
    const last = runs.at(-1);
    if (last && last.system === bySystem) last.events.push(e);
    else runs.push({ system: bySystem, events: [e] });
  }
  let lastSequence = 0;
  for (const run of runs) {
    const listed = run.events.map((e, n) => ({
      n,
      id: uuidv7(),
      project_id: e.projectId,
      type: e.type,
      subject_id: e.subjectId,
      case_id: e.caseId ?? null,
      payload: e.payload,
      occurred_at: (e.at ?? scope.now).toISOString(),
    }));
    const insert = (into: Tx) =>
      one<{ sequence: string | null }>(
        into,
        sql`WITH written AS (
              INSERT INTO events (id, organization_id, project_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
              SELECT e.id, ${scope.organizationId}, e.project_id, e.type, e.subject_id, e.case_id, e.payload, e.occurred_at, ${scope.actorId}
                FROM jsonb_to_recordset(${jsonb(listed)})
                  AS e(n int, id uuid, project_id uuid, type text, subject_id uuid, case_id uuid, payload jsonb, occurred_at timestamptz)
               ORDER BY e.n
              RETURNING sequence)
            SELECT max(sequence) AS sequence FROM written`,
      );
    const written = run.system && systemId ? await asActor(tx, systemId, insert) : await insert(tx);
    lastSequence = Number(written?.sequence);
  }
  return lastSequence;
}

/**
 * After-commit work that fails, such as deleting duplicate bytes from storage, and rollback work
 * that fails, such as removing bytes a rolled-back upload stored, are written to the audit log
 * where an Admin sees them.
 */
async function recordFailure(
  deps: ServiceDeps,
  caller: CallerContext,
  options: Pick<ContextOptions<unknown>, "auditSubject">,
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
 * registry's own refusal of one, is a request that is not valid; a wait the pool's limits cut short
 * is busy, to try again; the database's own refusal of a write the session may not make, a row
 * policy's new-row check or a guard trigger's, is not permitted (`refusedByDatabase`).
 */
export function translateDatabaseError(error: unknown): unknown {
  const busy = busyDatabase(error);
  if (busy) return busy;
  // A write the session may no longer make, refused by the database's own check rather than
  // matching no row: said as the service says it, never as a failed query (owner, 2026-11-07).
  if (refusedByDatabase(error)) return notPermitted();
  const code = databaseCode(error);
  if (code === "23505") return new ServiceError("conflict", "That already exists.");
  if (code === "22P02" || code === "22008" || code === "22021" || code === "22P05") {
    return new ServiceError("invalid", "The request is not valid.");
  }
  return error;
}

/**
 * Runs `fn` in one transaction as the caller, as `runInContext` does, with a unique violation
 * translated to a conflict and a ServiceError's own after-rollback work run. `execute` runs every
 * registry operation through it, and a service method outside the registry, such as adding a
 * file from the emailed page, runs its transactions through it too.
 */
export function runAs<T>(
  deps: ServiceDeps,
  caller: CallerContext,
  operation: string,
  fn: (ctx: OperationContext) => Promise<T>,
  now: Date = deps.clock.now(),
  settle?: (ctx: OperationContext, result: T, lastSequence: number | null) => Promise<void>,
): Promise<T> {
  return runInContext(
    deps,
    caller,
    {
      auditSubject: { kind: "operation", detail: { operation } },
      asRequest: true,
      now,
      ...(settle ? { settle } : {}),
    },
    fn,
  );
}
