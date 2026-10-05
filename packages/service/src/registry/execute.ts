import { isPerson } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { consumeMagicLink } from "../auth/magic-links.ts";
import { invalid, isServiceError, notFound, notPermitted, ServiceError } from "../errors.ts";
import { scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { withSession } from "../session/index.ts";
import { runInContext } from "./context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "./definition.ts";
import { claimKey, completeKey, releaseKey, requestHash } from "./idempotency.ts";
import type { Registry } from "./index.ts";

export interface Executed {
  status: number;
  body: unknown;
  /** The stored answer of an earlier request with the same key. */
  replayed: boolean;
}

export interface Executor extends ServiceDeps {
  registry: Registry;
}

/**
 * Runs one operation for one caller: validates the input, resolves permissions, applies the
 * idempotency key, does the operation's work that must not wait in a transaction, opens the
 * transaction, and maps every failure to a ServiceError.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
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
  if (op.tier === 4 && !op.tierByRequirementKind && !isPerson(caller.actor.kind)) {
    throw notPermitted("Only a person can do that.");
  }
  // An emailed link authorizes deciding its one Assignment through the registry and nothing else.
  // Attaching a file from the emailed page is a service method of its own (email/attach.ts).
  if (caller.magicLink && (op.name !== "decide" || caller.dryRun)) {
    throw notPermitted("An emailed link can only record a decision.");
  }
  const now = executor.clock.now();
  const key = op.kind !== "read" && !caller.dryRun ? caller.idempotencyKey : undefined;
  let claim: string | undefined;
  if (key !== undefined) {
    const claimed = await claimKey(executor.db, caller.session, {
      key,
      operation: op.name,
      hash: requestHash(op.name, input),
      now,
    });
    if (typeof claimed !== "string") {
      if (claimed.status >= 400) throw fromStored(claimed.body);
      return { status: claimed.status, body: claimed.body, replayed: true };
    }
    claim = claimed;
  }
  const status = op.status ?? 200;
  try {
    const prepared = await op.prepare?.(executor, caller, input);
    const body = await runAs(
      executor,
      caller,
      op.name,
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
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
        const result = await op.handler(ctx, input, prepared);
        const body = op.output.parse(serialize(result));
        // The answer is stored in the transaction of its effect: both commit, or neither does.
        // A request that outlived its claim gives way to the retry that took the claim over.
        if (claim !== undefined && !(await completeKey(tx, claim, { status, body }))) {
          throw new ServiceError("in_flight", "This request is still being processed.");
        }
        return body;
      },
      now,
    );
    return { status, body, replayed: false };
  } catch (error) {
    if (claim !== undefined) {
      // An answer that would differ on a retry (a port that is away) is not stored.
      if (isServiceError(error) && error.status < 500) {
        await withSession(executor.db, caller.session, (tx) =>
          completeKey(tx, claim, { status: error.status, body: toStored(error) }),
        );
      } else {
        await releaseKey(executor.db, caller.session, claim);
      }
    }
    throw error;
  }
}

/**
 * Runs `fn` in one transaction as the caller, as `runInContext` does, with a unique violation
 * translated to a conflict and a ServiceError's own after-rollback work run. `execute` runs every
 * registry operation through it, and a service method outside the registry, such as attaching a
 * file from the emailed page, runs its transactions through it too.
 */
export function runAs<T>(
  deps: ServiceDeps,
  caller: CallerContext,
  operation: string,
  fn: (ctx: OperationContext) => Promise<T>,
  now: Date = deps.clock.now(),
): Promise<T> {
  return runInContext(
    deps,
    caller,
    {
      auditSubject: { kind: "operation", detail: { operation } },
      translateErrors: true,
      afterRollback: true,
      now,
    },
    fn,
  );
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
