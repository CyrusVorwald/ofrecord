import {
  assistantOf,
  type Drafted,
  type DraftReason,
  type PermissionDecision,
} from "@ofrecord/schemas";
import { draftReasonSentences, isJudgement } from "@ofrecord/schemas/lists";
import type { Span } from "@ofrecord/schemas/provenance";
import { audit } from "../audit/log.ts";
import { notPermitted } from "../errors.ts";
import { runInContext } from "../registry/context.ts";
import type {
  CallerContext,
  Gated,
  GatewayDeps,
  Operation,
  ServiceDeps,
} from "../registry/definition.ts";
import { type Tx, withSession } from "../session/index.ts";
import { freeTextPaths, reachesOutside } from "./findings.ts";
import { placeOf } from "./place.ts";
import { policyFor } from "./policy.ts";
import { type Act, channelKindOf, decide, decidedBy, effectRecord } from "./rules.ts";
import {
  asDrafted,
  type DraftRow,
  draftCaseStanding,
  findRetry,
  inputHashOf,
  insertDraft,
} from "./store.ts";
import { namedConfirmation } from "./target.ts";
import {
  confirmationOf,
  isClientChannel,
  isGatedChannel,
  ownSessionOnly,
  requirementKindOf,
  tierReasons,
} from "./tiers.ts";

/**
 * The gateway every outside agent and every App passes (ADR 0013, sections 1 to 3 and 9; ADR 0014,
 * section 1): Claude Code, Codex, Gemini CLI, an agency's own agent, any MCP or REST OAuth client
 * acting as a Member, and an App acting as itself. The server decides, whatever the client, the
 * model, or the annotations say: the tiers and their findings, the channel's mode, and the
 * permission rules give act, draft, or deny, the strictest winning; an act records the rule that
 * let it through, a Draft is stored for its person, and a refusal names the rule. An App has no
 * person to send a Draft, so what would draft its call refuses it. No layer, rule, or mode lets an
 * outside client or an App decide a judgement.
 */

/** What an App submits for its own Installation, which the administrator's approval governs. */
const OWN_VERSION = "submit-app-version";

/** The tier an operation acts at for this input: `decide` and `reconfirm` by their Requirement's kind. */
async function tierOf(
  tx: Tx,
  deps: ServiceDeps,
  op: Operation,
  input: Record<string, unknown>,
  channel: string,
): Promise<Act["tier"]> {
  // A start that also submits decides its starter's submission, so it takes decide's tier for a
  // submission (wave 7, review S6): an outside client's submit is drafted as its decide would be.
  if (op.name === "start-case" && input.submit === true) return Math.max(op.tier, 3) as Act["tier"];
  if (!op.tierByRequirementKind) return op.tier;
  const kind = await requirementKindOf(tx, op, input);
  const judgement = kind === null || isJudgement(kind);
  // The deployment's switch stops an outside client drafting a judgement, never the assistant,
  // whose judgement is always a Draft for its own person (ADR 0013, section 3).
  if (judgement && isClientChannel(channel) && !deps.defaults.mcp_tier4_enabled)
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
  const app = channelKindOf(caller.channel) === "app";
  const tier = await tierOf(tx, deps, op, input, caller.channel);
  const assistant = tier === 4 ? "person" : tier === 3 ? "draft" : assistantOf(op);
  const findings: DraftReason[] = [];
  // A 2a write is drafted when it carries free text or reaches outside (ADR 0013, section 3). An
  // App's text is its own, written as its App Actor and named so, so free text holds no App.
  if (tier === 2 && assistant === "direct") {
    if (!app && modelTextPaths(op, input, caller.turn).length > 0) findings.push("text");
    if (await reachesOutside(tx, input)) findings.push("outside");
  }
  // After the turn read outside text, every write it makes is drafted, whatever its class or who
  // can see it (ADR 0013, section 8, as built in wave 6), so planted text never causes a write.
  if (caller.turn?.readOutsideText) findings.push("outside_text_read");
  // A follow-up the assistant proposes is only ever a Draft (ADR 0018, section 4), and no rule
  // loosens a finding, so an Organization's act rule cannot let one act.
  if (caller.turn?.proposeOnly) findings.push("follow_up");
  const place = await placeOf(tx, input);
  return {
    operation: op.name,
    group: op.group,
    tier,
    assistant,
    channel: caller.channel,
    projectId: place.projectId,
    process: place.process,
    ...(place.unresolved ? { unresolved: true } : {}),
    fields: fieldsOf(input),
    tierReasons: reasonsAt(op, tier, app),
    findings,
  };
}

const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The whole pieces of what the person typed, any of which a value may be to count as theirs: the
 * whole of it, each line, each sentence, the words after a label (`Comment: Ship it Friday.`), and
 * each quoted span. A fragment of a sentence never is, so the model cannot pass off a part that
 * reverses what was meant ("approve it" out of "don't approve it") as the person's (static review A3).
 */
function typedPieces(typed: string): Set<string> {
  const pieces = new Set<string>();
  const add = (piece: string) => {
    const p = squeezed(piece);
    if (p) pieces.add(p);
  };
  add(typed);
  for (const line of typed.split(/\n+/)) {
    add(line);
    for (const sentence of line.match(/[^.!?]+[.!?]*/g) ?? []) {
      add(sentence);
      const labelled = /^[^:]{1,40}:\s*(.+)$/.exec(sentence.trim());
      if (labelled?.[1]) add(labelled[1]);
    }
    const labelled = /^[^:]{1,40}:\s*(.+)$/.exec(line.trim());
    if (labelled?.[1]) add(labelled[1]);
  }
  for (const quoted of typed.matchAll(/["\u201c]([^"\u201d]+)["\u201d]/g)) add(quoted[1] ?? "");
  return pieces;
}

/**
 * The free-text values of an input the model wrote (ADR 0013, section 3): in the assistant, a value
 * that is one whole piece of what the person typed in that turn (`typedPieces`) is the person's;
 * over MCP or REST the server cannot see the person's words, so every free-text value counts.
 */
export function modelTextPaths(
  op: Pick<Operation, "input">,
  input: Record<string, unknown>,
  turn: CallerContext["turn"],
): string[] {
  const pieces = typedPieces(turn?.personText ?? "");
  return freeTextPaths(op.input, input).filter((field) => {
    const value = squeezed(String(valueAt(input, field) ?? ""));
    return !(turn && value.length > 0 && pieces.has(value));
  });
}

/**
 * The fields an act sets, as a rule names them: each input field, and each key of an object it
 * holds, `values.amount` beside `values`, so a rule can name one Attribute (static review N3).
 */
export function fieldsOf(input: Record<string, unknown>): string[] {
  return Object.entries(input).flatMap(([key, value]) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? [key, ...Object.keys(value).map((inner) => `${key}.${inner}`)]
      : [key],
  );
}

/**
 * Why the tiers hold the act at its tier. An App's `decide` or `reconfirm` at tier 3 is on a
 * submission or acknowledgement the Process names it on, which the engine holds it to (ADR 0014,
 * section 1), so the Process's author is the person who said it may.
 */
function reasonsAt(op: Operation, tier: Act["tier"], app: boolean): DraftReason[] {
  if (tier === 4) return ["judgement"];
  if (tier === 3) return app && op.tierByRequirementKind ? [] : ["command"];
  return tierReasons(op);
}

/** Records a refusal by a rule or a mode, in a transaction of its own, and refuses. */
async function refuse(
  deps: ServiceDeps,
  caller: CallerContext,
  op: Operation,
  decision: PermissionDecision,
): Promise<never> {
  const scope = { ...caller.session, now: deps.clock.now() };
  const detail = {
    operation: op.name,
    rule: decision.rule,
    matched: decision.matched,
    ...(decision.why.length > 0 ? { why: decision.why } : {}),
  };
  await withSession(deps.db, caller.session, (tx) =>
    audit(tx, scope, {
      kind: effectRecord.deny,
      actorId: caller.actor.id,
      channel: caller.channel,
      detail,
    }),
  );
  throw notPermitted(refusalSentence(caller, op, decision));
}

/** Why a call is refused, in one sentence naming the client or the App and what decided it. */
function refusalSentence(
  caller: CallerContext,
  op: Operation,
  decision: PermissionDecision,
): string {
  const app = caller.app?.name;
  if (decision.rule.id === "not-granted")
    return `${app ?? "This app"} was not granted ${op.name}. An administrator can grant it.`;
  if (decision.rule.kind === "mode")
    return app ? `${app} may only read here.` : "This client may only read.";
  if (!app) return `This client cannot do that here, under ${decidedBy(decision.rule)}.`;
  const reason = decision.why.find((r) => r !== "permission");
  if (decision.rule.effect === "deny" || !reason)
    return `${app} cannot do that here, under ${decidedBy(decision.rule)}.`;
  // What would wait for a person refuses an App, which has none to send a Draft (ADR 0014).
  return `${app} cannot do that here. ${draftReasonSentences[reason]} A person can, or an administrator can allow it for ${app} with a rule.`;
}

/**
 * The decision, with what a rehearsal finds when it would act on a 2a write: one that supersedes a
 * Decision cannot be taken back, and one that asks someone outside the Organization reaches outside
 * (ADR 0013, section 3).
 */
async function rehearsed(
  deps: GatewayDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
  act: Act,
  policy: Awaited<ReturnType<typeof policyFor>>,
): Promise<PermissionDecision> {
  const decision = decide(act, policy.rules, policy.modes);
  if (decision.effect !== "act" || act.tier !== 2 || act.assistant !== "direct") return decision;
  const { superseded, outside } = await deps.rehearse(op, caller, input);
  const found: DraftReason[] = [
    ...(superseded ? (["irreversible"] as const) : []),
    ...(outside && !act.findings.includes("outside") ? (["outside"] as const) : []),
  ];
  if (found.length === 0) return decision;
  return decide({ ...act, findings: [...act.findings, ...found] }, policy.rules, policy.modes);
}

/**
 * Decides one write from an outside client or an App. Reads and every other channel pass through
 * untouched: a person's own call in OfRecord is never gated, and an API token is not an outside
 * client (ADR 0013, section 2). A dry run meets the same refusals as the act, the person's own
 * operations and a rule that denies it, and is never held as a Draft: it answers what the act
 * would.
 */
export async function gateway(
  deps: GatewayDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<Gated> {
  if (op.kind === "read" || !isGatedChannel(caller.channel)) return {};
  if (ownSessionOnly(op)) throw notPermitted("Only you can do this, in OfRecord.");
  if (caller.app && op.name === OWN_VERSION) return {};
  if (caller.dryRun) return refusedDryRun(deps, op, caller, input);
  const { kind, act, policy } = await actAndPolicy(deps, op, caller, input);
  // An App never decides a judgement: its review or approval goes on to the engine, whose
  // authority check refuses it in its own words (ADR 0014, section 1), as it refuses any other.
  if (kind === "app" && act.tier === 4) return {};
  const decision = await rehearsed(deps, op, caller, input, act, policy);
  if (decision.effect === "deny") return refuse(deps, caller, op, decision);
  if (decision.effect === "draft")
    return { drafted: { draft: await hold(deps, op, caller, input, decision) } };
  return { permission: { rule: decision.rule, matched: decision.matched } };
}

/** The act a call would be, its channel's kind, and the policy that decides it. */
async function actAndPolicy(
  deps: GatewayDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
) {
  const kind = channelKindOf(caller.channel);
  return withSession(deps.db, caller.session, async (tx) => ({
    kind,
    act: await actOf(tx, deps, op, caller, input),
    policy: await policyFor(tx, kind),
  }));
}

/**
 * An outside caller's dry run: refused as the act would be by a rule that denies it, else
 * answered, without the rehearsal a Draft is decided by and without holding one.
 */
async function refusedDryRun(
  deps: GatewayDeps,
  op: Operation,
  caller: CallerContext,
  input: Record<string, unknown>,
): Promise<Gated> {
  const { kind, act, policy } = await actAndPolicy(deps, op, caller, input);
  if (kind === "app" && act.tier === 4) return {};
  const decision = decide(act, policy.rules, policy.modes);
  if (decision.effect === "deny") return refuse(deps, caller, op, decision);
  return {};
}

/**
 * Whether a Draft found by the same call's hash answers this call: an open one always (it is the
 * same proposal, stale or not), a resolved one only for the very call that made it, at the same
 * case version. The same act proposed again after the case moved, once the first was sent or
 * discarded, is a new proposal and makes a new Draft for the person to decide. For a turn stored
 * as it runs, a superseded one, set aside for the person and never by them, as a brief's that did
 * not finish (quality F-7), is no answer: the turn makes a new Draft rather than naming one the
 * person no longer sees. Any other caller's retry still answers it and its fate.
 */
const isRetryOf = (found: DraftRow, input: Record<string, unknown>, caller: CallerContext) =>
  found.status === "open" ||
  ((found.status !== "superseded" || !caller.turn?.kept) &&
    found.input.expected_version === input.expected_version);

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
  // Hashed as the person reviews it, its version aside, so a retry finds its Draft whatever the case
  // moved to, and the Draft stored hashes the same.
  const hash = inputHashOf(op.name, input);
  const retry = await withSession(deps.db, caller.session, async (tx) => {
    const found = await findRetry(tx, {
      owner: caller.actor.id,
      channel: caller.channel,
      operation: op.name,
      hash,
      now,
    });
    return found && isRetryOf(found, input, caller)
      ? asDrafted(found, deps.publicUrl, await draftCaseStanding(tx, found))
      : null;
  });
  if (retry) return retry;
  const answer = (
    op.kind === "command" && !input.file_id
      ? await deps.preview(op, caller, input)
      : (await deps.rehearse(op, caller, input)).body
  ) as { confirmation?: string; difference?: { sentences: string[] } } | undefined;
  const subject = { kind: "operation" as const, detail: { operation: op.name } };
  const byModel = new Set(modelTextPaths(op, input, caller.turn));
  return runInContext(deps, caller, { auditSubject: subject, asRequest: true }, async (ctx) => {
    const row = await insertDraft(ctx, {
      operation: op.name,
      input,
      why: decision.why,
      decision,
      confirmation:
        answer?.confirmation ?? (await namedConfirmation(ctx.tx, confirmationOf(op, input), input)),
      changes: answer?.difference?.sentences ?? [],
      provenance: freeTextPaths(op.input, input).map((field) => {
        const end = String(valueAt(input, field) ?? "").length;
        const by: Span["by"] = byModel.has(field) ? "model" : "person";
        return { field, spans: [{ start: 0, end, by }] };
      }),
    });
    // An assistant's Draft is named on its turn in the Draft's own commit (quality F-1).
    await caller.turn?.kept?.(ctx, {
      operation: op.name,
      draft: { id: row.id, confirmation: row.confirmation },
    });
    return asDrafted(row, deps.publicUrl, await draftCaseStanding(ctx.tx, row));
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
