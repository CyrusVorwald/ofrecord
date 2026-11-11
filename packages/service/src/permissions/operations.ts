import { uuidv7 } from "@ofrecord/db/ids";
import { joinNames } from "@ofrecord/engine";
import {
  contracts as all,
  assistantOf,
  type ChannelMode,
  channelModes,
  type DraftReason,
  type OperationDefinition,
  type PermissionDecision,
  type RuleLayer,
  recordedLayers,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/permissions";
import { isJudgement } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { placeOf } from "../drafts/place.ts";
import { modeRows, newestRules, type RuleRow, storedMode, storedRule } from "../drafts/policy.ts";
import {
  type Act,
  channelKindOf,
  decide,
  decisionSentence,
  looseningRefusal,
  modeInForce,
  type StoredRule,
} from "../drafts/rules.ts";
import { isGatedChannel, ownSessionOnly, requirementKindOf, tierReasons } from "../drafts/tiers.ts";
import { invalid, notFound, refused } from "../errors.ts";
import { implement, type Operation, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { jsonb, lockTx, textArray } from "../sql.ts";

/**
 * Permission rules and modes (ADR 0013, section 9): saved as versions at their layer, checked
 * against their own examples and against loosening when saved, and explained by the same code the
 * write path decides with (drafts/rules.ts).
 */

const contractOf = new Map<string, OperationDefinition>(all.map((c) => [c.name, c]));
const groups = new Set<string>(all.map((c) => c.group));

/**
 * An act as the rules read it from the registry alone, for an example, the "explain" read, and the
 * MCP tool list: a judgement read at tier 4, and no finding about an input, which only a real call
 * has.
 */
export function actFromRegistry(
  op: Pick<
    OperationDefinition,
    "name" | "group" | "tier" | "sensitive" | "tierByRequirementKind" | "destructive"
  >,
  at: {
    channel: string;
    projectId?: string | null;
    process?: string | null;
    fields?: readonly string[];
  },
): Act {
  const tier = op.tierByRequirementKind ? 4 : op.tier;
  return {
    operation: op.name,
    group: op.group,
    tier,
    assistant: tier === 4 ? "person" : assistantOf(op),
    channel: at.channel,
    projectId: at.projectId ?? null,
    process: at.process ?? null,
    fields: at.fields ?? [],
    tierReasons: tier === 4 ? ["judgement"] : (tierReasons(op as Operation) as DraftReason[]),
    findings: [],
  };
}

const STAYS_AT_LAYER = "A rule stays at its layer. Save a new one instead.";

/**
 * Checks the caller may write at the layer, and answers where the row goes. `owner` is the person
 * layer's existing row's owner, absent for a new row, which is the caller's by construction.
 */
function placeFor(
  ctx: OperationContext,
  input: { layer: RuleLayer; project_id?: string | undefined },
  owner?: string | null,
): { projectId: string | null; ownerActorId: string | null } {
  if (input.layer === "project") {
    if (!input.project_id)
      throw invalid("Name the project.", [{ path: ["project_id"], message: "Name the project." }]);
    ctx.require("project.manage", input.project_id);
    return { projectId: input.project_id, ownerActorId: null };
  }
  if (input.project_id)
    throw invalid("Only a project's rule names a project.", [
      { path: ["project_id"], message: "Only a project's rule names a project." },
    ]);
  if (input.layer === "organization") {
    ctx.require("org.manage", null);
    return { projectId: null, ownerActorId: null };
  }
  // A person's own rule or mode: an existing one must be the caller's; a new one is theirs, as it
  // is written with the caller as owner (row-level security holds that too).
  // A row with no owner is an Organization's or a Project's, which a person's save cannot move.
  if (owner === null) throw invalid(STAYS_AT_LAYER);
  if (!ctx.permissions.owns(owner ?? ctx.actor.id)) throw notFound("That rule was not found.");
  return { projectId: null, ownerActorId: ctx.actor.id };
}

const asRule = (r: RuleRow) => ({
  rule_id: r.rule_id,
  version: r.version,
  layer: r.layer as RuleLayer,
  project_id: r.project_id,
  owner_actor_id: r.owner_actor_id,
  effect: r.effect as "act" | "draft" | "deny",
  name: r.name,
  operations: r.operations ?? [],
  channels: r.channels ?? [],
  processes: r.processes ?? [],
  fields: r.fields ?? [],
  judge_required: r.judge_required,
  examples: (Array.isArray(r.examples) ? r.examples : []) as never[],
  removed: r.removed,
  installation_id: r.installation_id,
  created_at: r.created_at.toISOString(),
  created_by_actor_id: r.created_by_actor_id,
});

const listPermissionRules = implement(contracts.listPermissionRules, {
  scope: "handler",
  async handler(ctx) {
    const rules = (await newestRules(ctx.tx)).filter((r) => !r.removed).map(asRule);
    const modes = (await modeRows(ctx.tx)).map((m) => ({
      layer: m.layer,
      project_id: m.project_id,
      owner_actor_id: m.owner_actor_id,
      channel_kind: m.channel_kind,
      modes: m.modes,
    }));
    return { rules, modes };
  },
});

/** The rules in force, with one rule's new version in place of its old. */
async function rulesWith(tx: Tx, replacing: StoredRule | null) {
  const stored = (await newestRules(tx))
    .filter((r) => !r.removed && r.rule_id !== replacing?.ruleId)
    .map(storedRule);
  return replacing ? [...stored, replacing] : stored;
}

/** The decision `rules` give an act, with the modes of its channel. */
async function decideWith(
  tx: Tx,
  act: Act,
  rules: Awaited<ReturnType<typeof rulesWith>>,
): Promise<PermissionDecision> {
  const modes = (await modeRows(tx, channelKindOf(act.channel))).map(storedMode);
  return decide(act, rules, modes);
}

const effectWords = { act: "act", draft: "a draft", deny: "a refusal" } as const;

/**
 * The rule a save changes, none for a new one, read under the rule's lock, so two saves of it take
 * turns (runtime R1-6). Not found, an App's grant, a removed rule, or one saved since `base`, the
 * version its editor opened, is refused: a save never brings back a removed rule or replaces
 * another's unseen. The contract requires `base` with the rule, and `execute` has parsed the input
 * by it before the handler runs (registry/execute.ts), so a rule here always comes with its base.
 */
async function savedBefore(
  ctx: OperationContext,
  ruleId: string | undefined,
  base: number | undefined,
) {
  if (!ruleId) return null;
  await lockTx(ctx.tx, "permission_rule", ruleId);
  const previous = await newestOf(ctx.tx, ruleId);
  if (!previous) throw notFound("That rule was not found.");
  refuseInstallationRule(previous);
  const changed = (message: string) =>
    refused({
      code: "permission-rule-changed",
      message: `${message} Your changes were not saved.`,
    });
  if (previous.removed) throw changed(`${previous.name} was removed.`);
  if (base !== previous.version)
    throw changed(
      `Version ${previous.version} of ${previous.name} was saved after the version you edited.`,
    );
  return previous;
}

const savePermissionRule = implement(contracts.savePermissionRule, {
  scope: "handler",
  async handler(ctx, input) {
    const previous = await savedBefore(ctx, input.rule_id, input.base_version);
    const place = placeFor(ctx, input, previous ? previous.owner_actor_id : undefined);
    const unknown = input.operations.find(
      (o) => o !== "*" && !(o.startsWith("group:") ? groups.has(o.slice(6)) : contractOf.has(o)),
    );
    if (unknown)
      throw invalid(`${unknown} is not an operation.`, [
        { path: ["operations"], message: `${unknown} is not an operation.` },
      ]);
    if (previous && (previous.layer !== input.layer || previous.project_id !== place.projectId))
      throw invalid(STAYS_AT_LAYER);
    const named = input.operations
      .map((o) => contractOf.get(o))
      .filter((c): c is OperationDefinition => c !== undefined)
      .map((c) => actFromRegistry(c, { channel: input.channels?.[0] ?? "mcp" }));
    const loosens = looseningRefusal({ layer: input.layer, effect: input.effect }, named);
    if (loosens) throw invalid(loosens, [{ path: ["effect"], message: loosens }]);
    const rule: StoredRule = {
      ruleId: input.rule_id ?? uuidv7(),
      version: (previous?.version ?? 0) + 1,
      layer: input.layer,
      projectId: place.projectId,
      effect: input.effect,
      operations: input.operations,
      channels: input.channels ?? [],
      processes: input.processes ?? [],
      fields: input.fields ?? [],
    };
    await checkExamples(ctx, input.examples, rule);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO permission_rules (id, organization_id, rule_id, version, layer, project_id, owner_actor_id, effect, name,
            operations, channels, processes, fields, judge_required, examples, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${rule.ruleId}, ${rule.version}, ${rule.layer}, ${place.projectId},
            ${place.ownerActorId}, ${rule.effect}, ${input.name}, ${textArray(rule.operations)}, ${textArray(rule.channels)},
            ${textArray(rule.processes)}, ${textArray(rule.fields)}, ${input.judge_required ?? false}, ${jsonb(input.examples)}, ${ctx.actor.id})`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "permission_rule.saved",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "permission_rule",
      subjectId: rule.ruleId,
      detail: { version: rule.version, layer: rule.layer, effect: rule.effect },
    });
    return asRule(await mustNewest(ctx.tx, rule.ruleId));
  },
});

/**
 * Each example must get the effect its author expects from the whole layered set with this rule's
 * new version in it, as Codex checks a rule's `match` and `not_match` examples when it loads.
 */
async function checkExamples(
  ctx: OperationContext,
  examples: readonly {
    operation: string;
    channel: string;
    project_id?: string | undefined;
    process?: string | undefined;
    fields?: string[] | undefined;
    expect: "act" | "draft" | "deny";
  }[],
  rule: StoredRule,
): Promise<void> {
  // The rules are read once for every example; each example's channel reads its own modes.
  const rules = await rulesWith(ctx.tx, rule);
  for (const [i, example] of examples.entries()) {
    const op = contractOf.get(example.operation);
    if (!op) {
      const message = `${example.operation} is not an operation.`;
      throw invalid(message, [{ path: ["examples", i, "operation"], message }]);
    }
    const act = actFromRegistry(op, {
      channel: example.channel,
      projectId: example.project_id ?? null,
      process: example.process ?? null,
      fields: example.fields ?? [],
    });
    const decision = await decideWith(ctx.tx, act, rules);
    if (decision.effect !== example.expect) {
      const message = `Example ${i + 1} gets ${effectWords[decision.effect]}, not ${effectWords[example.expect]}: ${decisionSentence(decision, op.name)}`;
      throw invalid(message, [{ path: ["examples", i, "expect"], message }]);
    }
  }
}

const newestOf = (tx: Tx, ruleId: string) =>
  one<RuleRow>(
    tx,
    sql`SELECT rule_id, version, layer, project_id, owner_actor_id, effect, name, operations, channels, processes, fields,
               judge_required, examples, removed, installation_id, created_at, created_by_actor_id
          FROM permission_rules WHERE rule_id = ${ruleId} ORDER BY version DESC LIMIT 1`,
  );

async function mustNewest(tx: Tx, ruleId: string): Promise<RuleRow> {
  const found = await newestOf(tx, ruleId);
  if (!found) throw notFound("That rule was not found.");
  return found;
}

/** An Installation's grant changes only with its Installation (ADR 0014, section 1). */
function refuseInstallationRule(rule: RuleRow): void {
  if (rule.installation_id)
    throw invalid("This rule is what an app was granted. Change it on the app's page.");
}

const removePermissionRule = implement(contracts.removePermissionRule, {
  scope: "handler",
  async handler(ctx, input) {
    // The save's lock, so a removal and a save of one rule take turns (runtime R1-6).
    await lockTx(ctx.tx, "permission_rule", input.rule_id);
    const previous = await mustNewest(ctx.tx, input.rule_id);
    if (previous.removed) return asRule(previous);
    refuseInstallationRule(previous);
    placeFor(
      ctx,
      { layer: previous.layer as RuleLayer, project_id: previous.project_id ?? undefined },
      previous.owner_actor_id,
    );
    await ctx.tx.execute(
      sql`INSERT INTO permission_rules (id, organization_id, rule_id, version, layer, project_id, owner_actor_id, effect, name,
            operations, channels, processes, fields, judge_required, examples, removed, created_by_actor_id)
          SELECT ${uuidv7()}, organization_id, rule_id, version + 1, layer, project_id, owner_actor_id, effect, name,
            operations, channels, processes, fields, judge_required, examples, true, ${ctx.actor.id}
            FROM permission_rules WHERE rule_id = ${input.rule_id} AND version = ${previous.version}`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "permission_rule.removed",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "permission_rule",
      subjectId: input.rule_id,
      detail: { version: previous.version + 1 },
    });
    return asRule(await mustNewest(ctx.tx, input.rule_id));
  },
});

/** A mode as a sentence names it. */
const modeWords: Record<ChannelMode, string> = {
  read_only: "read only",
  draft_all: "draft every write",
  default: "the default",
};

const setPermissionMode = implement(contracts.setPermissionMode, {
  scope: "handler",
  async handler(ctx, input) {
    const place = placeFor(ctx, input);
    const modes = [...new Set(input.modes)];
    // An App has no person to send a Draft, so drafting its every write means refusing them: it is
    // read only, which says so (ADR 0014, section 1).
    if (input.channel_kind === "app" && modes.includes("draft_all"))
      throw invalid("An app cannot draft. Choose read only to stop its writes.", [
        { path: ["modes"], message: "An app cannot draft. Choose read only to stop its writes." },
      ]);
    if (input.layer !== "organization" && modes.length > 1)
      throw invalid("Choose one mode.", [{ path: ["modes"], message: "Choose one mode." }]);
    if (input.layer !== "organization" && modes[0]) {
      const offered = (await modeRows(ctx.tx, input.channel_kind)).find(
        (m) => m.layer === "organization",
      );
      const allowed = offered?.modes.length ? offered.modes : channelModes;
      if (!allowed.includes(modes[0])) {
        const message = `The organization does not offer ${modeWords[modes[0]]}. Choose ${joinNames(
          allowed.map((m) => modeWords[m]),
          "or",
        )}.`;
        throw invalid(message, [{ path: ["modes"], message }]);
      }
    }
    const where = sql`layer = ${input.layer} AND project_id IS NOT DISTINCT FROM ${place.projectId}::uuid
                      AND owner_actor_id IS NOT DISTINCT FROM ${place.ownerActorId}::uuid AND channel_kind = ${input.channel_kind}`;
    if (modes.length === 0) await ctx.tx.execute(sql`DELETE FROM permission_modes WHERE ${where}`);
    else
      await ctx.tx.execute(
        sql`INSERT INTO permission_modes (id, organization_id, layer, project_id, owner_actor_id, channel_kind, modes, created_by_actor_id)
            VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.layer}, ${place.projectId}, ${place.ownerActorId},
              ${input.channel_kind}, ${textArray(modes)}, ${ctx.actor.id})
            ON CONFLICT ON CONSTRAINT permission_modes_place_unique DO UPDATE SET modes = EXCLUDED.modes`,
      );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "permission_mode.changed",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "permission_mode",
      detail: {
        layer: input.layer,
        project_id: place.projectId,
        channel_kind: input.channel_kind,
        modes,
      },
    });
    const rows = await modeRows(ctx.tx);
    return {
      modes: rows.map((m) => ({
        layer: m.layer,
        project_id: m.project_id,
        owner_actor_id: m.owner_actor_id,
        channel_kind: m.channel_kind,
        modes: m.modes,
      })),
    };
  },
});

/**
 * The act the "explain" read decides, read as the write path reads it where the input lets it: a
 * `decide` or `reconfirm` at its Requirement's tier, in its Case's Project and Process (N2).
 */
async function placedAct(
  tx: Tx,
  op: OperationDefinition,
  input: {
    channel: string;
    project_id?: string | undefined;
    process?: string | undefined;
    case_id?: string | undefined;
    requirement_id?: string | undefined;
  },
  fields: string[],
): Promise<Act> {
  const placed = input.case_id ? await placeOf(tx, { case_id: input.case_id }) : null;
  const act = actFromRegistry(op, {
    channel: input.channel,
    projectId: placed?.projectId ?? input.project_id ?? null,
    process: placed?.process ?? input.process ?? null,
    fields,
  });
  if (!op.tierByRequirementKind || !input.case_id || !input.requirement_id) return act;
  const kind = await requirementKindOf(tx, op, {
    case_id: input.case_id,
    requirement_id: input.requirement_id,
  });
  if (kind === null || isJudgement(kind)) return act;
  // An App's is on a Requirement the Process names it on, which the engine holds it to.
  const app = channelKindOf(input.channel) === "app";
  return { ...act, tier: 3, assistant: "draft", tierReasons: app ? [] : ["command"] };
}

const explainPermission = implement(contracts.explainPermission, {
  scope: "handler",
  async handler(ctx, input) {
    const op = contractOf.get(input.operation);
    if (!op) throw notFound("That operation does not exist.");
    const fields = (input.fields ?? "").split(",").filter((f) => f !== "");
    const act = await placedAct(ctx.tx, op, input, fields);
    const decision =
      op.kind === "read"
        ? {
            effect: "act" as const,
            why: [],
            rule: {
              kind: "builtin" as const,
              layer: "builtin" as const,
              id: "read",
              version: 1,
              effect: "act" as const,
            },
            matched: [],
          }
        : await decideWith(ctx.tx, act, await rulesWith(ctx.tx, null));
    const modes = (await modeRows(ctx.tx, channelKindOf(input.channel))).map(storedMode);
    const chain = recordedLayers.map((layer) => ({
      layer,
      mode:
        layer === "builtin"
          ? null
          : layer === "organization"
            ? modeInForce(
                modes.filter((m) => m.layer === "organization"),
                act.projectId,
              ).mode
            : (modes.find(
                (m) => m.layer === layer && (layer === "person" || m.projectId === act.projectId),
              )?.modes[0] ?? null),
      rules: decision.matched.filter((r) => r.layer === layer),
    }));
    return { ...decision, chain, sentence: decisionSentence(decision, op.name) };
  },
});

export const permissionOperations = [
  listPermissionRules,
  savePermissionRule,
  removePermissionRule,
  setPermissionMode,
  explainPermission,
];

/**
 * The writes this caller's outside client could never make on its channel, which the MCP tool list
 * leaves out (ADR 0013, section 9; the research's slice A, item 5): every write in `read_only`, and
 * any a rule denies whatever the input, read as the rules read the registry.
 */
export async function deniedOperations(tx: Tx, channel: string): Promise<Set<string>> {
  const rules = (await newestRules(tx)).filter((r) => !r.removed).map(storedRule);
  const modes = (await modeRows(tx, channelKindOf(channel))).map(storedMode);
  // What only a person's own session calls is never listed to a client (wave 5 OA-8, X-N6).
  const denied = new Set<string>();
  // Rules scoped to a Project, a Process, or a field may not reach every call: only a rule that
  // reaches every call leaves a tool out.
  const unscoped = rules.filter(
    (r) => r.layer !== "project" && r.processes.length === 0 && r.fields.length === 0,
  );
  for (const op of all) {
    if (isGatedChannel(channel) && ownSessionOnly(op)) denied.add(op.name);
    if (op.kind === "read") continue;
    if (decide(actFromRegistry(op, { channel }), unscoped, modes).effect === "deny")
      denied.add(op.name);
  }
  return denied;
}
