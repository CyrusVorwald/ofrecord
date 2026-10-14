import {
  assistantOf,
  type Drafted,
  type DraftReason,
  type PermissionDecision,
  type RuleRef,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { notPermitted } from "../errors.ts";
import { runInContext } from "../registry/context.ts";
import type { CallerContext, Operation, ServiceDeps } from "../registry/definition.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { freeTextPaths, reachesOutside } from "./findings.ts";
import { policyFor } from "./policy.ts";
import { type Act, channelKindOf, decide, decidedBy, effectRecord } from "./rules.ts";
import { asDrafted, caseVersionOf, findRetry, inputHashOf, insertDraft } from "./store.ts";
import {
  confirmationOf,
  isOutsideClient,
  judgementKinds,
  requirementKindOf,
  tierReasons,
} from "./tiers.ts";

/**
 * The gateway every outside agent passes (ADR 0013, sections 1 to 3 and 9): Claude Code, Codex,
 * Gemini CLI, an agency's own agent, or any MCP or REST OAuth client acting as a Member. The
 * server decides, whatever the client, the model, or the annotations say: the tiers and their
 * findings, the channel's mode, and the permission rules give act, draft, or deny, the strictest
 * winning; an act records the rule that let it through, a Draft is stored for its person, and a
 * refusal names the rule. No layer, rule, or mode lets an outside client decide a judgement.
 */

/** What the gateway needs of the executor: the operation's own checks, run and rolled back. */
export interface GatewayDeps extends ServiceDeps {
  /** Runs the operation as the caller and rolls it back; answers its output and whether it superseded a Decision. */
  rehearse(
    op: Operation,
    caller: CallerContext,
    input: Record<string, unknown>,
  ): Promise<{ body: unknown; superseded: boolean }>;
  /** A command's preview, through the registry. */
  preview(op: Operation, caller: CallerContext, input: Record<string, unknown>): Promise<unknown>;
  /** An operation of the registry by name. */
  operation(name: string): Operation | undefined;
}

/** What the gateway decided: a Draft to answer with, or the rule an act goes ahead under. */
export type Gated =
  | { drafted: Drafted }
  | { permission: { rule: RuleRef; matched: RuleRef[] } }
  | Record<string, never>;

/** The operations on a person's own Drafts that only their own session in OfRecord may call. */
const personalOperations = new Set(["update-draft", "audit-draft"]);

/** Where the act is: its Project and Process, read as the caller. */
async function placeOf(
  tx: Tx,
  input: Record<string, unknown>,
): Promise<{ projectId: string | null; process: string | null }> {
  const caseId = typeof input.case_id === "string" ? input.case_id : null;
  const found = caseId
    ? await one<{ project_id: string; slug: string }>(
        tx,
        sql`SELECT c.project_id, p.slug FROM cases c JOIN processes p ON p.id = c.process_id WHERE c.id = ${caseId}`,
      )
    : null;
  const projectId =
    found?.project_id ?? (typeof input.project_id === "string" ? input.project_id : null);
  return { projectId, process: found?.slug ?? null };
}

/** The tier an operation acts at for this input: `decide` and `reconfirm` by their Requirement's kind. */
async function tierOf(
  tx: Tx,
  deps: ServiceDeps,
  op: Operation,
  input: Record<string, unknown>,
): Promise<Act["tier"]> {
  if (!op.tierByRequirementKind) return op.tier;
  const kind = await requirementKindOf(tx, op, input);
  const judgement = kind === null || judgementKinds.has(kind);
  if (judgement && !deps.defaults.mcp_tier4_enabled)
    throw notPermitted("This deployment does not let an MCP client draft a review or approval.");
  return judgement ? 4 : 3;
}

/** The act as the rules read it, with the findings about its input that need no rehearsal. */
async function actOf(
  tx: Tx,
  deps: ServiceDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<Act> {
  const tier = await tierOf(tx, deps, op, input);
  const assistant = tier === 4 ? "person" : tier === 3 ? "draft" : assistantOf(op);
  const tierReasonsNow: DraftReason[] =
    tier === 4 ? ["judgement"] : tier === 3 ? ["command"] : tierReasons(op);
  const findings: DraftReason[] = [];
  // A 2a write is drafted when it carries free text or reaches outside (ADR 0013, section 3).
  if (tier === 2 && assistant === "direct") {
    if (freeTextPaths(op.input, input).length > 0) findings.push("text");
    if (await reachesOutside(tx, input)) findings.push("outside");
  }
  const place = await placeOf(tx, input);
  return {
    operation: op.name,
    group: op.group,
    tier,
    assistant,
    channel: caller.channel,
    projectId: place.projectId,
    process: place.process,
    fields: Object.keys(input),
    tierReasons: tierReasonsNow,
    findings,
  };
}

/** Records a refusal by a rule or a mode, in a transaction of its own, and refuses. */
async function refuse(
  deps: ServiceDeps,
  caller: CallerContext,
  op: Operation,
  decision: PermissionDecision,
): Promise<never> {
  const scope = { ...caller.session, now: deps.clock.now() };
  const detail = { operation: op.name, rule: decision.rule, matched: decision.matched };
  await withSession(deps.db, caller.session, (tx) =>
    audit(tx, scope, {
      kind: effectRecord.deny,
      actorId: caller.actor.id,
      channel: caller.channel,
      detail,
    }),
  );
  throw notPermitted(
    decision.rule.kind === "mode"
      ? "This client may only read."
      : `This client cannot do that here, under ${decidedBy(decision.rule)}.`,
  );
}

/**
 * Decides one write from an outside client. Reads, previews, and every other channel pass through
 * untouched: a person's own call in OfRecord is never gated, and an API token is not an outside
 * client (ADR 0013, section 2).
 */
export async function gateway(
  deps: GatewayDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<Gated> {
  if (caller.dryRun || op.kind === "read" || !isOutsideClient(caller.channel)) return {};
  if (personalOperations.has(op.name)) throw notPermitted("Only you can do this, in OfRecord.");
  const kind = channelKindOf(caller.channel);
  const { act, policy } = await withSession(deps.db, caller.session, async (tx) => ({
    act: await actOf(tx, deps, op, caller, input),
    policy: await policyFor(tx, kind),
  }));
  let decision = decide(act, policy.rules, policy.modes);
  // A 2a write that would act is rehearsed first: one that supersedes a Decision cannot be taken
  // back, and is drafted (ADR 0013, section 3).
  if (decision.effect === "act" && act.tier === 2 && act.assistant === "direct") {
    const { superseded } = await deps.rehearse(op, caller, input);
    if (superseded)
      decision = decide(
        { ...act, findings: [...act.findings, "irreversible"] },
        policy.rules,
        policy.modes,
      );
  }
  if (decision.effect === "deny") return refuse(deps, caller, op, decision);
  if (decision.effect === "draft")
    return { drafted: { draft: await hold(deps, op, caller, input, decision) } };
  return { permission: { rule: decision.rule, matched: decision.matched } };
}

/**
 * Holds a write as a Draft for its person (ADR 0013, section 4): the same call within a day answers
 * the same Draft and its fate; otherwise the operation's own checks run now, as sending would run
 * them, so a Draft the person could not send is refused with the operation's own refusal, and the
 * Draft is stored with the drafter's input, its text's provenance, and the rule that decided it.
 */
async function hold(
  deps: GatewayDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
  decision: PermissionDecision,
): Promise<Drafted["draft"]> {
  const now = deps.clock.now();
  const hash = inputHashOf(op.name, input);
  const retry = await withSession(deps.db, caller.session, async (tx) => {
    const found = await findRetry(tx, {
      owner: caller.actor.id,
      channel: caller.channel,
      operation: op.name,
      hash,
      now,
    });
    return found ? asDrafted(found, deps.publicUrl, await caseVersionOf(tx, found.case_id)) : null;
  });
  if (retry) return retry;
  const answer = (
    op.kind === "command" && !input.file_id
      ? await deps.preview(op, caller, input)
      : (await deps.rehearse(op, caller, input)).body
  ) as { confirmation?: string; difference?: { sentences: string[] } } | undefined;
  const subject = { kind: "operation" as const, detail: { operation: op.name } };
  return runInContext(deps, caller, { auditSubject: subject, asRequest: true }, async (ctx) => {
    const row = await insertDraft(ctx, {
      operation: op.name,
      input,
      why: decision.why,
      decision,
      confirmation: answer?.confirmation ?? confirmationOf(op, input),
      changes: answer?.difference?.sentences ?? [],
      provenance: freeTextPaths(op.input, input).map((field) => ({
        field,
        spans: [
          { start: 0, end: String(valueAt(input, field) ?? "").length, by: "model" as const },
        ],
      })),
    });
    return asDrafted(row, deps.publicUrl, row.base_version);
  });
}

/** The value at a dotted path of an input. */
export function valueAt(input: Record<string, unknown>, path: string): unknown {
  let at: unknown = input;
  for (const key of path.split(".")) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}
