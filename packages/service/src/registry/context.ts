import { audit } from "../audit/log.ts";
import { databaseCode, isServiceError, ServiceError } from "../errors.ts";
import {
  type EffectivePermissions,
  effectivePermissions,
  systemPermissions,
} from "../permissions.ts";
import { withSession } from "../session/index.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "./definition.ts";

/**
 * A failure's message as it is stored: without the NUL character, which `text` and `jsonb`
 * refuse, and cut to a length the audit log and the job row can hold.
 */
export function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll("\u0000", "").slice(0, 2000);
}

interface ContextOptions {
  /** The Actor's permissions; resolved from the caller's grants in the transaction when absent. */
  permissions?: EffectivePermissions;
  /** What an `after_commit_failed` audit names as its subject; the error joins the detail. */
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
 * permissions, the ports, and after-commit and rollback work. After-commit work runs once the
 * transaction holds, and a failure of it is audited as `after_commit_failed` so nothing fails
 * silently (docs/product-principles.md, 2); when the transaction fails, the rollback work runs and
 * the error is thrown on. Requests (`runAs`), jobs, and the emailed page's reads all run here.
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
  let result: T;
  try {
    result = await withSession(deps.db, caller.session, async (tx) => {
      const permissions =
        options.permissions ??
        (caller.actor.kind === "system"
          ? systemPermissions()
          : await effectivePermissions(tx, caller.actor.id));
      return fn({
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
      });
    }).catch((error: unknown) => {
      throw options.asRequest ? translateDatabaseError(error) : error;
    });
  } catch (error) {
    for (const work of onRollback) await work().catch(() => {});
    if (options.asRequest && isServiceError(error) && error.afterRollback) {
      await error.afterRollback((session, work) => withSession(deps.db, session, work));
    }
    throw error;
  }
  for (const work of afterCommit) {
    await work().catch((error: unknown) => recordAfterCommitFailure(deps, caller, options, error));
  }
  return result;
}

/**
 * After-commit work that fails, such as deleting duplicate bytes from storage, is written to the
 * audit log where an Admin sees it.
 */
async function recordAfterCommitFailure(
  deps: ServiceDeps,
  caller: CallerContext,
  options: ContextOptions,
  error: unknown,
): Promise<void> {
  const { kind, id, detail } = options.auditSubject;
  await withSession(deps.db, caller.session, (tx) =>
    audit(
      tx,
      {
        organizationId: caller.session.organizationId,
        actorId: caller.actor.id,
        now: deps.clock.now(),
      },
      {
        kind: "after_commit_failed",
        actorId: caller.actor.id,
        channel: caller.channel,
        subjectKind: kind,
        ...(id ? { subjectId: id } : {}),
        detail: { ...detail, error: cleanError(error) },
      },
    ),
  ).catch((auditError: unknown) =>
    console.error("after_commit_failed could not be audited", cleanError(error), auditError),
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
  if (code === "23505")
    return new ServiceError("conflict", "That already exists.", {
      cause: String((error as { cause?: { detail?: string } })?.cause?.detail ?? ""),
    });
  if (code === "22P02" || code === "22008" || code === "22021" || code === "22P05") {
    return new ServiceError("invalid", "The request is not valid.");
  }
  return error;
}
