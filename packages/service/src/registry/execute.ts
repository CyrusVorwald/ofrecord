import type { Db } from "@ofrecord/db";
import type { Clock, Ports } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { consumeMagicLink } from "../auth/magic-links.ts";
import { invalid, isServiceError, notFound, notPermitted, ServiceError } from "../errors.ts";
import { effectivePermissions, systemPermissions } from "../permissions.ts";
import { scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { withSession } from "../session/index.ts";
import {
  type CallerContext,
  isHuman,
  type OperationContext,
  type ServiceDefaults,
} from "./definition.ts";
import { claimKey, completeKey, releaseKey, requestHash } from "./idempotency.ts";
import type { Registry } from "./index.ts";

export interface Executed {
  status: number;
  body: unknown;
  /** The stored answer of an earlier request with the same key. */
  replayed: boolean;
}

export interface Executor {
  db: Db;
  ports: Ports;
  clock: Clock;
  defaults: ServiceDefaults;
  publicUrl: string;
  registry: Registry;
}

/**
 * Runs one operation for one caller: validates the input, resolves permissions, applies the
 * idempotency key, opens the transaction, and maps every failure to a ServiceError.
 */
export async function execute(
  executor: Executor,
  name: string,
  caller: CallerContext,
  rawInput: unknown,
): Promise<Executed> {
  const op = executor.registry.get(name);
  if (!op) throw notFound("That operation does not exist.");
  const parsed = op.input.safeParse(rawInput ?? {});
  if (!parsed.success) throw invalid("The request is not valid.", parsed.error.issues);
  const input = parsed.data as Record<string, unknown>;
  if (caller.dryRun && op.kind !== "command") throw invalid("Only a command can be previewed.");
  if (op.tier === 4 && !op.tierByRequirementKind && !isHuman(caller.actor.kind)) {
    throw notPermitted("Only a person can do that.");
  }
  // An emailed link authorizes deciding its one Assignment through the registry and nothing else.
  // Attaching a file from the emailed page is a service method of its own (email/attach.ts).
  if (caller.magicLink && (op.name !== "decide" || caller.dryRun)) {
    throw notPermitted("An emailed link can only record a decision.");
  }
  const now = executor.clock.now();
  const key = op.kind !== "read" && !caller.dryRun ? caller.idempotencyKey : undefined;
  if (key !== undefined) {
    const stored = await claimKey(executor.db, caller.session, {
      key,
      operation: op.name,
      hash: requestHash(op.name, input),
      now,
      command: op.kind === "command",
    });
    if (stored) {
      if (stored.status >= 400) throw fromStored(stored.body);
      return { status: stored.status, body: stored.body, replayed: true };
    }
  }
  try {
    const body = await runAs(
      executor,
      caller,
      op.name,
      async (ctx) => {
        const { tx } = ctx;
        if (op.kind !== "command") {
          if (op.scope === "project") {
            if (typeof input.project_id !== "string") throw invalid("Name the project.");
            // A Project the session cannot see is not found, whatever the caller holds elsewhere.
            const visible = await tx.execute(
              sql`SELECT 1 FROM projects WHERE id = ${input.project_id} AND id = ANY((SELECT visible_project_ids())::uuid[])`,
            );
            if (visible.rowCount === 0) throw notFound("That project was not found.");
            for (const p of op.permissions) ctx.require(p, input.project_id);
          } else if (op.scope === "organization") {
            for (const p of op.permissions) ctx.require(p, null);
          }
        }
        if (caller.magicLink) {
          // Used before the command runs, in its transaction: a refusal rolls the use back too.
          await consumeMagicLink(tx, scopeOf(ctx), {
            linkId: caller.magicLink.id,
            signedInAs: caller.magicLink.signedInAs,
            caseId: String(input.case_id),
            requirementId: String(input.requirement_id),
            defaults: executor.defaults,
            channel: caller.channel,
          });
        }
        const result = await op.handler(ctx, input);
        return op.output.parse(serialize(result));
      },
      now,
    );
    const status = op.status ?? 200;
    if (key !== undefined) await completeKey(executor.db, caller.session, key, { status, body });
    return { status, body, replayed: false };
  } catch (error) {
    if (key !== undefined) {
      if (isServiceError(error)) {
        await completeKey(executor.db, caller.session, key, {
          status: error.status,
          body: toStored(error),
        });
      } else {
        await releaseKey(executor.db, caller.session, key);
      }
    }
    throw error;
  }
}

/**
 * Runs `fn` in one transaction as the caller, with the context a handler receives: resolved
 * permissions, the ports, and after-commit and rollback work. After-commit work runs once the
 * transaction holds and a failure of it is audited; on a failure the rollback work runs, then the
 * error's own after-rollback work, and the error is thrown. `execute` runs every registry
 * operation through it, and a service method outside the registry, such as attaching a file from
 * the emailed page, runs its transactions through it too.
 */
export async function runAs<T>(
  executor: Omit<Executor, "registry">,
  caller: CallerContext,
  operation: string,
  fn: (ctx: OperationContext) => Promise<T>,
  now: Date = executor.clock.now(),
): Promise<T> {
  const afterCommit: (() => Promise<void>)[] = [];
  const onRollback: (() => Promise<void>)[] = [];
  try {
    const result = await withSession(executor.db, caller.session, async (tx) => {
      const permissions =
        caller.actor.kind === "system"
          ? systemPermissions()
          : await effectivePermissions(tx, caller.actor.id);
      const ctx: OperationContext = {
        ...caller,
        tx,
        now,
        clock: executor.clock,
        ports: executor.ports,
        defaults: executor.defaults,
        publicUrl: executor.publicUrl,
        permissions,
        require: permissions.require,
        afterCommit: (fn) => afterCommit.push(fn),
        onRollback: (fn) => onRollback.push(fn),
      };
      return fn(ctx);
    }).catch((error: unknown) => {
      throw translateDatabaseError(error);
    });
    for (const work of afterCommit) {
      await work().catch((error: unknown) =>
        recordAfterCommitFailure(executor, caller, operation, error),
      );
    }
    return result;
  } catch (error) {
    for (const work of onRollback) await work().catch(() => {});
    if (isServiceError(error) && error.afterRollback) {
      await error.afterRollback((session, fn) => withSession(executor.db, session, fn));
    }
    throw error;
  }
}

/**
 * After-commit work that fails, such as deleting duplicate bytes from storage, is written to the
 * audit log where an Admin sees it: nothing fails silently (docs/product-principles.md, 2).
 */
async function recordAfterCommitFailure(
  executor: Omit<Executor, "registry">,
  caller: CallerContext,
  operation: string,
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await withSession(executor.db, caller.session, (tx) =>
    audit(
      tx,
      {
        organizationId: caller.session.organizationId,
        actorId: caller.actor.id,
        now: executor.clock.now(),
      },
      {
        kind: "after_commit_failed",
        actorId: caller.actor.id,
        channel: caller.channel,
        subjectKind: "operation",
        detail: { operation, error: message },
      },
    ),
  ).catch(() => {});
}

/** A unique violation the handler did not foresee is a conflict, not a crash. */
function translateDatabaseError(error: unknown): unknown {
  const code =
    (error as { cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
  if (code === "23505")
    return new ServiceError("conflict", "That already exists.", {
      cause: String((error as { cause?: { detail?: string } })?.cause?.detail ?? ""),
    });
  return error;
}

const toStored = (error: ServiceError) => ({
  error: { code: error.code, message: error.message, details: error.details },
});

function fromStored(body: unknown): ServiceError {
  const e = (
    body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
  )?.error;
  const error = new ServiceError(
    (e?.code as ServiceError["code"]) ?? "invalid",
    e?.message ?? "The request could not be completed.",
    e?.details ?? {},
  );
  error.replayed = true;
  return error;
}
