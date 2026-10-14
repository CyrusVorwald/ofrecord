import { isPerson } from "@ofrecord/engine";
import { personOnly, personOnlyMessage } from "@ofrecord/schemas";
import { gateApp, recordSensitiveAct } from "../apps/gate.ts";
import { audit } from "../audit/log.ts";
import { consumeMagicLink } from "../auth/magic-links.ts";
import { supersededHere } from "../drafts/findings.ts";
import { type GatewayDeps, gateway } from "../drafts/gateway.ts";
import { effectRecord } from "../drafts/rules.ts";
import { sendDraft } from "../drafts/send.ts";
import { markSent } from "../drafts/store.ts";
import {
  inFlight,
  invalid,
  invalidFields,
  invalidRequest,
  isServiceError,
  notFound,
  notPermitted,
  plainParse,
  ServiceError,
} from "../errors.ts";
import { newestEventSequence, newestSequenceIn } from "../events.ts";
import { readProject, refuseIfArchived } from "../projects.ts";
import { scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { withSession } from "../session/index.ts";
import { runInContext } from "./context.ts";
import type { CallerContext, Operation, OperationContext, ServiceDeps } from "./definition.ts";
import { claimKey, completeKey, releaseKey, requestHash } from "./idempotency.ts";
import type { Registry } from "./index.ts";

interface Executed {
  status: number;
  body: unknown;
  /** The stored answer of an earlier request with the same key. */
  replayed: boolean;
  /**
   * The response's `meta.sync_id` (ADR 0011): the last event sequence the operation wrote, or the
   * Organization's newest when it wrote none; a replay answers the first request's.
   */
  syncId: number;
}

interface Executor extends ServiceDeps {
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
  asked: CallerContext,
  rawInput: unknown,
): Promise<Executed> {
  const op = executor.registry.get(name);
  if (!op) throw notFound("That operation does not exist.");
  // An App acts only within its Installation's grants, and never as a person (ADR 0014): told so
  // before its input is read.
  gateApp(op, asked.app);
  const nul = nulAt(rawInput);
  if (nul) throw invalidFields([{ path: nul, message: "Text cannot hold a null character." }]);
  const parsed = op.input.safeParse(rawInput ?? {}, plainParse);
  if (!parsed.success) throw invalidRequest(parsed.error, op.input);
  const input = parsed.data as Record<string, unknown>;
  if (asked.dryRun && op.kind !== "command") throw invalid("Only a command can be previewed.");
  if (personOnly(op, input) && !isPerson(asked.actor.kind))
    throw notPermitted(personOnlyMessage(op));
  // An emailed link authorizes deciding its one Assignment through the registry and nothing else.
  // Adding a file from the emailed page is a service method of its own (email/add-evidence.ts).
  if (asked.magicLink && (op.name !== "decide" || asked.dryRun)) {
    throw notPermitted("An emailed link can only record a decision.");
  }
  // A Draft is sent by running its act as the person, through this function (drafts/send.ts).
  if (op.name === "send-draft")
    return sendDraft(gatewayDeps(executor), asked, input, (n, c, i) => execute(executor, n, c, i));
  // The gateway every outside agent passes: act under a rule, a Draft, or a refusal (ADR 0013).
  const gated = await gateway(gatewayDeps(executor), op, asked, input);
  if ("drafted" in gated) {
    const syncId = await newestEventSequence(executor.db, asked.session);
    return { status: 202, body: gated.drafted, replayed: false, syncId };
  }
  const caller: CallerContext =
    "permission" in gated ? { ...asked, permission: gated.permission } : asked;
  const now = executor.clock.now();
  const key = op.kind !== "read" && !caller.dryRun ? caller.idempotencyKey : undefined;
  if (key !== undefined && key.length > 255) {
    throw invalid("An idempotency key is at most 255 characters.");
  }
  let claim: string | undefined;
  if (key !== undefined) {
    // A command's key follows its body less `expected_version`, so a retry sent from a Case read
    // again after a lost answer replays that answer (DECISIONS.md).
    const { expected_version: _, ...body } = input;
    const claimed = await claimKey(executor.db, caller.session, {
      key,
      operation: op.name,
      hash: requestHash(op.name, op.kind === "command" ? body : input),
      now,
    });
    if (typeof claimed !== "string") {
      if (claimed.status >= 400) throw fromStored(claimed.body);
      const syncId = claimed.syncId ?? (await newestEventSequence(executor.db, caller.session));
      return { status: claimed.status, body: claimed.body, replayed: true, syncId };
    }
    claim = claimed;
  }
  // A preview creates nothing, so it answers 200 whatever the command's own status.
  const status = caller.dryRun ? 200 : (op.status ?? 200);
  let syncId = 0;
  try {
    const prepared = await op.prepare?.(executor, caller, input);
    const body = await runAs(
      executor,
      caller,
      op.name,
      async (ctx) => {
        await checkScope(ctx, op, input);
        await recordSensitiveAct(ctx, op);
        if (caller.magicLink) {
          // Used before the command runs, in its transaction: a refusal rolls the use back too.
          const { id, signedInAs } = caller.magicLink;
          const target = {
            caseId: String(input.case_id),
            requirementId: String(input.requirement_id),
          };
          await consumeMagicLink(ctx, { id, ...target }, signedInAs);
        }
        const result = await op.handler(ctx, input, prepared);
        return op.output.parse(serialize(result));
      },
      now,
      // After the events are written, in their transaction, so the stored answer carries their
      // sync id: both commit, or neither does. A request that outlived its claim gives way to the
      // retry that took the claim over, and its events roll back with it.
      async (ctx, body, lastSequence) => {
        await recordAct(ctx, op.name, body);
        syncId = lastSequence ?? (await newestSequenceIn(ctx.tx, ctx.session.organizationId));
        if (claim !== undefined && !(await completeKey(ctx.tx, claim, { status, body, syncId }))) {
          throw inFlight();
        }
      },
    );
    return { status, body, replayed: false, syncId };
  } catch (error) {
    if (claim !== undefined) {
      // An answer that would differ on a retry (a port that is away) is not stored. Cleanup never
      // hides the cause: a claim it leaves behind is retaken after IN_FLIGHT_TAKEOVER_MS.
      if (isServiceError(error) && error.status < 500) {
        await withSession(executor.db, caller.session, (tx) =>
          completeKey(tx, claim, { status: error.status, body: toStored(error) }),
        ).catch(() => {});
      } else {
        await releaseKey(executor.db, caller.session, claim).catch(() => {});
      }
    }
    throw error;
  }
}

/**
 * The permission check and the archived guard an operation passes before its handler. A check in
 * the input's Project reads it once, not found when the caller cannot see it, whatever they hold
 * elsewhere; any other write that names a Project reads it for the guard alone. A write holds the
 * row `FOR KEY SHARE`, which archiving's `FOR UPDATE` waits on, and nothing changes in an archived
 * Project unless the operation allows it (DECISIONS.md). Commands are checked by the engine.
 */
async function checkScope(
  ctx: OperationContext,
  op: Operation,
  input: Record<string, unknown>,
): Promise<void> {
  const projectId = typeof input.project_id === "string" ? input.project_id : null;
  const write = op.kind !== "read";
  const inProject = op.scope === "project";
  const project =
    projectId && (inProject || write)
      ? await readProject(ctx.tx, projectId, { lock: write, visible: inProject })
      : null;
  if (inProject) for (const p of op.permissions) ctx.require(p, projectId as string);
  else if (op.scope === "organization") for (const p of op.permissions) ctx.require(p, null);
  if (project && write && !op.archived) refuseIfArchived(project);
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

/**
 * The path of the first string, a key or a value, that holds a NUL character, which Postgres text
 * and jsonb cannot store: every channel's input is refused at that field before any contract reads it.
 */
function nulAt(value: unknown, path: (string | number)[] = []): (string | number)[] | undefined {
  if (typeof value === "string") return value.includes("\u0000") ? path : undefined;
  if (typeof value !== "object" || value === null) return undefined;
  for (const [k, v] of Object.entries(value)) {
    const at = [...path, Array.isArray(value) ? Number(k) : k];
    if (k.includes("\u0000")) return at;
    const found = nulAt(v, at);
    if (found) return found;
  }
  return undefined;
}

const toStored = (error: ServiceError) => ({
  error: { code: error.code, message: error.message, details: error.details },
});

function fromStored(body: unknown): ServiceError {
  const { code, message, details } = (body as ReturnType<typeof toStored>).error;
  const error = new ServiceError(code, message, details);
  error.replayed = true;
  return error;
}

/**
 * What the record keeps of an act the gateway let through or a sent Draft ran, in the act's own
 * transaction (ADR 0013, sections 6 and 9; ADR 0017, section 7): the rule that decided it and
 * every rule that matched, on the act's channel; or the Draft marked sent, naming it.
 */
async function recordAct(ctx: OperationContext, operation: string, body: unknown): Promise<void> {
  if (ctx.permission)
    await audit(ctx.tx, scopeOf(ctx), {
      kind: effectRecord.act,
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "operation",
      detail: { operation, ...ctx.permission },
    });
  if (ctx.draft) await markSent(ctx, ctx.draft, operation, body);
}

/** Rolls a rehearsal back once the handler has answered. */
class Rehearsed extends Error {
  readonly body: unknown;
  readonly superseded: boolean;
  constructor(body: unknown, superseded: boolean) {
    super("rehearsed");
    this.body = body;
    this.superseded = superseded;
  }
}

/**
 * Runs the operation as the caller and rolls everything back, so a Draft the person could not send
 * is refused now with the operation's own refusal (ADR 0013, section 4); answers its output, and
 * whether it superseded a Decision, which no undo brings back.
 */
async function rehearse(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<{ body: unknown; superseded: boolean }> {
  const prepared = await op.prepare?.(executor, caller, input);
  try {
    await runAs(executor, caller, op.name, async (ctx) => {
      await checkScope(ctx, op, input);
      const body = op.output.parse(serialize(await op.handler(ctx, input, prepared)));
      throw new Rehearsed(body, await supersededHere(ctx.tx));
    });
  } catch (error) {
    if (error instanceof Rehearsed) return { body: error.body, superseded: error.superseded };
    throw error;
  }
  return { body: undefined, superseded: false };
}

/** The executor as the gateway uses it: a rehearsal, and a command's preview through the registry. */
const gatewayDeps = (executor: Executor): GatewayDeps => ({
  ...executor,
  rehearse: (op, caller, input) => rehearse(executor, op, caller, input),
  preview: async (op, caller, input) =>
    (await execute(executor, op.name, { ...caller, dryRun: true }, input)).body,
  operation: (name) => executor.registry.get(name),
});
