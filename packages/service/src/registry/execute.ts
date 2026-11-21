import { scryptSync } from "node:crypto";
import { isPerson } from "@ofrecord/engine";
import { personOnly, personOnlyMessage } from "@ofrecord/schemas";
import { nestedPast } from "@ofrecord/schemas/bounded";
import { rowId } from "@ofrecord/schemas/inputs";
import { BODY_NESTING_MAX, BODY_TOO_DEEP } from "@ofrecord/schemas/limits";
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
  whileBusy,
} from "../errors.ts";
import { newestEventSequence, newestSequenceIn } from "../events.ts";
import { limitDryRuns } from "../limiter.ts";
import { caseIn, readProject, refuseIfArchived, seesProject } from "../projects.ts";
import { serialize } from "../serialize.ts";
import { withSession } from "../session/index.ts";
import { runAs } from "./context.ts";
import type {
  Boundary,
  CallerContext,
  Executed,
  GatewayDeps,
  Operation,
  OperationContext,
  RegistryDeps,
  Rehearsal,
} from "./definition.ts";
import { claimKey, completeKey, releaseKey, requestHash } from "./idempotency.ts";
import type { Registry } from "./index.ts";

export interface Executor extends RegistryDeps {
  registry: Registry;
  /** The boundary stages, given by `createService` (drafts/boundary.ts). */
  boundary: Boundary;
}

/**
 * Runs one operation for one caller, as a pipeline of small stages: the operation and its input,
 * the boundary every caller that is not a person in OfRecord crosses, the idempotency key, the
 * operation's work that must not wait in a transaction, the transaction, and every failure mapped
 * to a ServiceError.
 */
export async function execute(
  executor: Executor,
  name: string,
  asked: CallerContext,
  rawInput: unknown,
): Promise<Executed> {
  const op = executor.registry.get(name);
  if (!op) throw notFound("That operation does not exist.");
  // An App acts only within its floor and token, and never as a person (ADR 0014): told so
  // before its input is read.
  executor.boundary.floor(op, asked.app);
  const input = await parsedOrScoped(executor, op, asked, rawInput);
  // The operation's outside work runs once, shared by a rehearsal and the act (static review N1),
  // and only for a caller its scope lets act on the Project and the Case it names (quality E-7).
  const prepare = once(async () => {
    if (!op.prepare) return undefined;
    await scopeChecked(executor, op, asked, input);
    return op.prepare(executor, asked, input);
  });
  const deps = gatewayDeps(executor, prepare);
  // A Draft is sent by running its act as the person, through this function (drafts/send.ts).
  if (op.name === "send-draft")
    return executor.boundary.send(deps, asked, input, executor.registryCall);
  // A retry with the same key is answered before anything is decided or rehearsed again (N1).
  const claim = await claimFor(executor, op, asked, input);
  if (claim.replay) return claim.replay;
  try {
    // The gateway every outside caller passes: act under a rule, a Draft, or a refusal (ADR 0013).
    const gated = await executor.boundary.gate(deps, op, asked, input);
    if ("drafted" in gated) return await answerDrafted(executor, asked, claim.id, gated.drafted);
    const caller: CallerContext =
      "permission" in gated ? { ...asked, permission: gated.permission } : asked;
    if (caller.dryRun && op.kind === "write")
      return await dryRunWrite(executor, op, caller, input, prepare);
    return await run(executor, op, caller, input, claim.id, prepare);
  } catch (error) {
    if (claim.id !== undefined) await settleClaim(executor, asked, claim.id, error);
    throw error;
  }
}

/** Runs `fn` at most once, every call answering its one result. */
function once<T>(fn: () => Promise<T> | T): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => {
    made ??= Promise.resolve().then(fn);
    return made;
  };
}

/** A held write's answer, 202 and the Draft, kept under the request's key so a retry replays it. */
async function answerDrafted(
  executor: Executor,
  asked: CallerContext,
  claim: string | undefined,
  drafted: unknown,
): Promise<Executed> {
  const syncId = await newestEventSequence(executor.db, asked.session);
  const answer = { status: 202, body: drafted, syncId };
  if (claim !== undefined)
    await withSession(executor.db, asked.session, (tx) => completeKey(tx, claim, answer));
  return { ...answer, replayed: false };
}

/** The input as the operation's contract reads it, refused before anything runs when it may not. */
function parsed(op: Operation, asked: CallerContext, rawInput: unknown): Record<string, unknown> {
  refuseDryRun(op, asked);
  // Counted once, without recursion, before any walk, hash or contract reads the body (runtime R5-1).
  if (nestedPast(rawInput, BODY_NESTING_MAX))
    throw invalidFields([{ path: [], message: BODY_TOO_DEEP }]);
  const nul = nulAt(rawInput);
  if (nul) throw invalidFields([{ path: nul, message: "Text cannot hold a null character." }]);
  const result = op.input.safeParse(rawInput ?? {}, plainParse);
  if (!result.success) throw invalidRequest(result.error, op.input);
  const input = result.data as Record<string, unknown>;
  if (personOnly(op, input) && !isPerson(asked.actor.kind))
    throw notPermitted(personOnlyMessage(op));
  // An emailed link authorizes deciding its one Assignment through the registry and nothing else.
  // Adding a file and stepping aside from the emailed page are service methods of their own
  // (email/add-evidence.ts, email/comment.ts).
  if (asked.magicLink && (op.name !== "decide" || asked.dryRun))
    throw notPermitted("An emailed link can only record a decision.");
  return input;
}

/**
 * The dry runs an operation takes (docs/api-surface.md, Dry runs): a command's, the engine's preview;
 * a write's, only where its contract takes one (`dryRun`), each counted against the caller's
 * allowance; a read's, none.
 */
function refuseDryRun(op: Operation, asked: CallerContext) {
  if (!asked.dryRun || op.kind === "command") return;
  if (op.kind === "read") throw invalid("A read changes nothing to preview.");
  if (!op.dryRun)
    throw invalid("This write cannot be previewed. Send it, and the server checks it.");
  limitDryRuns(asked.actor.id, new Date());
}

/**
 * The input as its contract reads it. A write's dry run whose input the contract refuses still
 * meets the checks the server alone can make before reading it, the caller's permission and the
 * Project's standing, so a form checked in the browser hears in one round what only the server
 * knows (owner, 24 October): their refusal comes first, else the contract's problems.
 */
async function parsedOrScoped(
  executor: Executor,
  op: Operation,
  asked: CallerContext,
  rawInput: unknown,
): Promise<Record<string, unknown>> {
  try {
    return parsed(op, asked, rawInput);
  } catch (error) {
    if (asked.dryRun && op.kind === "write" && op.dryRun && isServiceError(error, "invalid"))
      await scopeAlone(executor, op, asked, rawInput);
    throw error;
  }
}

/** The permission check and the archived guard alone, rolled back, on an input the contract refused. */
async function scopeAlone(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  rawInput: unknown,
): Promise<void> {
  const raw = (rawInput ?? {}) as Record<string, unknown>;
  const project = rowId.safeParse(raw.project_id);
  const input = project.success ? { project_id: project.data } : {};
  if (op.scope === "project" && !project.success) return;
  await scopeChecked(executor, op, caller, input);
}

/**
 * The operation's admission checked as `caller` in a transaction rolled back: what `admitted`
 * checks, then the Case its input names, read as the caller. Run before an operation's `prepare`,
 * so no other app is asked and no byte is stored for a caller who could not act, and before a dry
 * run's contract problems.
 */
async function scopeChecked(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<void> {
  try {
    await runAs(executor, caller, op.name, async (ctx) => {
      await admitted(executor.boundary, ctx, op, input);
      const { project_id, case_id } = input;
      if (typeof project_id === "string" && typeof case_id === "string")
        await caseIn(ctx.tx, { project_id, case_id });
      throw new Rehearsed({ body: undefined, superseded: false, outside: false });
    });
  } catch (error) {
    if (!(error instanceof Rehearsed)) throw error;
  }
}

/**
 * A write's dry run: the write rehearsed as its caller and rolled back, as
 * Kubernetes' server-side dry run answers, so every check it makes, its permission, a taken name,
 * the state it needs, is answered without anything stored; 200 with what it would have answered.
 */
async function dryRunWrite(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
  prepare: () => Promise<unknown>,
): Promise<Executed> {
  const { body } = await rehearse(executor, op, caller, input, prepare);
  const syncId = await newestEventSequence(executor.db, caller.session);
  return { status: 200, body, replayed: false, syncId };
}

/**
 * The write's idempotency claim, or the stored answer of an earlier request with the same key. A
 * command's key follows its body less `expected_version`, so a retry sent from a Case read again
 * after a lost answer replays that answer (DECISIONS.md).
 */
/** A secret as the idempotency hash takes it: scrypt, salted by the request's own key. */
const sealedSecret = (value: string, key: string) =>
  scryptSync(value, `idempotency:${key}`, 32).toString("base64url");

async function claimFor(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<{ id?: string; replay?: Executed }> {
  const key = op.kind !== "read" && !caller.dryRun ? caller.idempotencyKey : undefined;
  if (key === undefined) return {};
  if (key.length > 255) throw invalid("An idempotency key is at most 255 characters.");
  // An operation keyed by its own run answers a retry from its row (`keyedByRun`).
  if (op.keyedByRun) return {};
  const { expected_version: _, ...body } = input;
  // A secret, an access code, reaches the stored hash only through scrypt salted by the key, as
  // slow to guess as the code's own stored hash, so the same key with another code is refused as a
  // different body rather than replayed (wave 7).
  const kept = Object.fromEntries(
    Object.entries(op.kind === "command" ? body : input).map(([k, v]) =>
      op.secret?.includes(k) ? [k, sealedSecret(String(v), key)] : [k, v],
    ),
  );
  const claimed = await claimKey(executor.db, caller.session, {
    key,
    operation: op.name,
    hash: requestHash(op.name, kept),
    now: executor.clock.now(),
  });
  if (typeof claimed === "string") return { id: claimed };
  // A request whose answer is never kept runs again, with nothing claimed (`storedAnswer`).
  if ("idempotency" in claimed) return {};
  if (claimed.status >= 400) throw fromStored(claimed.body);
  const syncId = claimed.syncId ?? (await newestEventSequence(executor.db, caller.session));
  return { replay: { status: claimed.status, body: claimed.body, replayed: true, syncId } };
}

/** Runs the operation in its transaction, storing its answer under the claim when there is one. */
async function run(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
  claim: string | undefined,
  prepare: () => Promise<unknown>,
): Promise<Executed> {
  // A preview creates nothing, so it answers 200 whatever the command's own status.
  const status = caller.dryRun ? 200 : (op.status ?? 200);
  let syncId = 0;
  const prepared = await prepare();
  const store = () =>
    runAs(
      executor,
      caller,
      op.name,
      // The record of the act (the rule that let it through, the Draft it sent or superseded) is
      // part of the command, so the events it queues are written with the command's, before commit.
      async (ctx) => {
        const answer = await handled(executor.boundary, ctx, op, input, prepared);
        await executor.boundary.settle(ctx, op.name, input, answer);
        // An assistant's act is named on its turn in the act's own commit; a preview commits nothing
        // of the act, so it names nothing (quality F-1).
        if (op.kind !== "read" && !caller.dryRun)
          await caller.turn?.kept?.(ctx, { operation: op.name, body: answer });
        return answer;
      },
      executor.clock.now(),
      // After the events are written, in their transaction, so the stored answer carries their
      // sync id: both commit, or neither does. A request that outlived its claim gives way to the
      // retry that took the claim over, and its events roll back with it.
      async (ctx, answer, lastSequence) => {
        syncId = lastSequence ?? (await newestSequenceIn(ctx.tx, ctx.session.organizationId));
        if (
          claim !== undefined &&
          !(await completeKey(ctx.tx, claim, {
            status,
            body: op.storedAnswer ? op.storedAnswer(answer) : answer,
            syncId,
          }))
        )
          throw inFlight();
      },
    );
  const body = op.retryWhenBusy ? await whileBusy(store) : await store();
  return { status, body, replayed: false, syncId };
}

/** The operation's checks and its handler, in its transaction, its answer read by its contract. */
async function handled(
  boundary: Boundary,
  ctx: OperationContext,
  op: Operation,
  input: Record<string, unknown>,
  prepared: unknown,
): Promise<unknown> {
  await admitted(boundary, ctx, op, input);
  return answered(ctx, op, await op.handler(ctx, input, prepared));
}

/**
 * The handler's answer read by its contract, once the check-ran guard has passed: a `handler`-scoped
 * operation that needed a permission decision and recorded none throws, a 500 that rolls the
 * transaction back, in production as in tests, and is logged with the operation's name. This is
 * Pundit's `verify_authorized`, with the rollback Pundit cannot give.
 *
 * What it proves is that a decision ran (`require`, `requireOn`, `holds`, `holdsAnywhere`, `owns`),
 * not that the decision guarded the row written: a `require` on another Project satisfies it, as
 * `authorize` on any record satisfies Pundit. That stays with each operation's refusal tests and
 * row-level security. It covers the transaction only: what `prepare` did before it, and a port
 * called inside the handler, are not undone; and a handler called directly, not through the
 * registry (records/audit-watch.ts, email/comment.ts), passes no guard.
 */
function answered(ctx: OperationContext, op: Operation, answer: unknown): unknown {
  if (needsDecision(op) && !ctx.permissions.decided) {
    console.error(
      `registry: ${op.name} ran no permission check (channel ${ctx.channel}, ${ctx.actor.kind} actor)`,
    );
    throw new Error(`${op.name} ran no permission check.`);
  }
  return op.output.parse(serialize(answer));
}

/**
 * Whether an operation's handler must record a permission decision: a `handler`-scoped one that
 * declares a permission row-level security does not enforce (anything but `project.read`), or a
 * write that declares none. Reads of `project.read` alone, or of nothing, are filtered by row-level
 * security; `own` writes act only on the caller's rows.
 */
const needsDecision = (op: Operation) =>
  op.scope === "handler" &&
  (op.permissions.some((p) => p !== "project.read") ||
    (op.kind === "write" && op.permissions.length === 0));

/**
 * What lets the caller run the operation at all: its scope, and an emailed link's use, made
 * before the command runs, in its transaction, so a refusal rolls the use back too.
 */
async function admitted(
  boundary: Boundary,
  ctx: OperationContext,
  op: Operation,
  input: Record<string, unknown>,
): Promise<void> {
  await checkScope(ctx, op, input);
  if (!ctx.magicLink) return;
  const { id, signedInAs, accessCode } = ctx.magicLink;
  const target = { caseId: String(input.case_id), requirementId: String(input.requirement_id) };
  await boundary.useLink(ctx, { id, ...target }, signedInAs, accessCode);
}

/**
 * Settles a claim after a failure. An answer that would differ on a retry (a port that is away, or
 * a limit the caller will be under again shortly) is not stored. Cleanup never hides the cause: a
 * claim it leaves behind is retaken after IN_FLIGHT_TAKEOVER_MS.
 */
async function settleClaim(
  executor: Executor,
  caller: CallerContext,
  claim: string,
  error: unknown,
): Promise<void> {
  if (isServiceError(error) && error.status < 500 && error.code !== "too_many_requests") {
    await withSession(executor.db, caller.session, (tx) =>
      completeKey(tx, claim, { status: error.status, body: toStored(error) }),
    ).catch(() => {});
  } else {
    await releaseKey(executor.db, caller.session, claim).catch(() => {});
  }
}

/**
 * The permission check and the archived guard an operation passes before its handler. A check in
 * the input's Project reads it once, not found when the caller cannot see it, whatever they hold
 * elsewhere; any other write that names a Project reads it for the guard alone. A write holds the
 * row `FOR KEY SHARE`, which archiving's `FOR UPDATE` (`projectLock`) waits on, and nothing changes in an archived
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
      ? await readProject(ctx.tx, projectId, {
          lock: write && (op.projectLock ?? true),
          visible: inProject,
        })
      : null;
  if (inProject) for (const p of op.permissions) ctx.require(p, projectId as string);
  else if (op.scope === "organization") for (const p of op.permissions) ctx.require(p, null);
  if (project && write && !op.archived)
    await archivedGuard(ctx, project, { ...input, project_id: projectId as string }, inProject);
}

/**
 * The archived guard. Its refusal names the Project, so a caller who cannot see the Project is told
 * it is not found, however early the registry checks (DECISIONS.md, 2026-09-13): the Case the input
 * names is read as them first, so one who reaches it another way, by an emailed link, is told it is
 * archived; with no Case, the Project is not found.
 */
async function archivedGuard(
  ctx: OperationContext,
  project: Awaited<ReturnType<typeof readProject>>,
  input: Record<string, unknown> & { project_id: string },
  projectSeen: boolean,
): Promise<void> {
  const { project_id, case_id } = input;
  if (project.archived_at && !projectSeen && !(await seesProject(ctx.tx, project_id))) {
    if (typeof case_id !== "string") throw notFound("That project was not found.");
    await caseIn(ctx.tx, { project_id, case_id });
  }
  refuseIfArchived(project);
}

/** A field reached in the body, and the one that holds it. */
type NulAt = { key: string | number; parent: NulAt | undefined } | undefined;

/** The path a chain of fields names, from the body's root. */
const nulPath = (at: NulAt) => {
  const path: (string | number)[] = [];
  for (let a = at; a; a = a.parent) path.push(a.key);
  return path.reverse();
};

/** Whether a field's name, or its value as text, holds a NUL character. */
const holdsNul = (node: unknown, at: NulAt) =>
  (typeof at?.key === "string" && at.key.includes("\u0000")) ||
  (typeof node === "string" && node.includes("\u0000"));

/**
 * The path of the first string, a key or a value, that holds a NUL character, which Postgres text
 * and jsonb cannot store: every channel's input is refused at that field before any contract reads it.
 * Walked with a stack, not recursion; a body is no deeper than `BODY_NESTING_MAX` by then.
 */
function nulAt(value: unknown): (string | number)[] | undefined {
  const stack: [unknown, NulAt][] = [[value, undefined]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, at] = next;
    // A field's name is checked before its value, as each field is reached.
    if (holdsNul(node, at)) return nulPath(at);
    if (typeof node !== "object" || node === null) continue;
    const entries = Object.entries(node);
    // Pushed last first, so the first field is checked first.
    for (let i = entries.length - 1; i >= 0; i--) {
      const [k, v] = entries[i] as [string, unknown];
      stack.push([v, { key: Array.isArray(node) ? Number(k) : k, parent: at }]);
    }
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

/** Rolls a rehearsal back once the handler has answered. */
class Rehearsed extends Error {
  readonly found: Rehearsal;
  constructor(found: Rehearsal) {
    super("rehearsed");
    this.found = found;
  }
}

/**
 * Runs the operation as the caller and rolls everything back, so a Draft the person could not send
 * is refused now with the operation's own refusal (ADR 0013, section 4); answers its output, and
 * what it caused that no undo brings back or that reaches outside.
 */
async function rehearse(
  executor: Executor,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
  prepare: () => Promise<unknown>,
): Promise<Rehearsal> {
  const prepared = await prepare();
  try {
    await runAs(executor, caller, op.name, async (ctx) => {
      await checkScope(ctx, op, input);
      const body = answered(ctx, op, await op.handler(ctx, input, prepared));
      throw new Rehearsed({ body, ...(await executor.boundary.found(ctx)) });
    });
  } catch (error) {
    if (error instanceof Rehearsed) return error.found;
    throw error;
  }
  return { body: undefined, superseded: false, outside: false };
}

/** The executor as the gateway uses it: a rehearsal, and a command's preview through the registry. */
const gatewayDeps = (executor: Executor, prepare: () => Promise<unknown>): GatewayDeps => ({
  ...executor,
  rehearse: (op, caller, input) => rehearse(executor, op, caller, input, prepare),
  preview: async (op, caller, input) =>
    (await execute(executor, op.name, { ...caller, dryRun: true }, input)).body,
  operation: (name) => executor.registry.get(name),
});
