import {
  type AssistantMode,
  type ChannelKind,
  type ChannelMode,
  channelModes,
  type DraftReason,
  type PermissionDecision,
  type PermissionEffect,
  type RecordedLayer,
  type RuleLayer,
  type RuleRef,
} from "@ofrecord/schemas";
import { draftReasonSentences } from "@ofrecord/schemas/lists";

/**
 * Permission rules, layers, and modes (ADR 0013, section 9), as pure functions: the one place the
 * assistant's and an outside client's every act is decided, by the write path, the "explain" read,
 * and the examples a rule is saved with, so the three never disagree. A rule matches registry
 * names and structured fields from a closed list, never text. Every rule that matched is kept
 * beside the one that decided, as Codex keeps `matched_rules`.
 */

/** The version of the built-in rule set, the tiers and their findings, which moves with the product. */
const BUILTIN_VERSION = 1;

/** One act to decide: the operation as the registry states it, who calls it, and what it sets. */
export interface Act {
  operation: string;
  group: string;
  tier: 1 | 2 | 3 | 4;
  assistant: AssistantMode;
  /** `assistant`, `mcp:<client>`, or `api:<client>`. */
  channel: string;
  projectId: string | null;
  process: string | null;
  /** The input fields the act sets, by name. */
  fields: readonly string[];
  /** Why the tiers hold it (tierReasons), before any finding about its input. */
  tierReasons: readonly DraftReason[];
  /** What the service found about this input that makes a 2a write sensitive (ADR 0013, section 3). */
  findings: readonly DraftReason[];
}

/** A rule's version as stored, read under the caller's session. */
export interface StoredRule {
  ruleId: string;
  version: number;
  layer: RuleLayer;
  projectId: string | null;
  effect: PermissionEffect;
  operations: readonly string[];
  channels: readonly string[];
  processes: readonly string[];
  fields: readonly string[];
  /** Set when the stored row could not be read: it matches nothing if it allows and binds if not. */
  unreadable?: true;
}

/** A layer's mode for the act's channel kind, as stored. */
export interface StoredMode {
  id: string;
  layer: RuleLayer;
  projectId: string | null;
  modes: readonly ChannelMode[];
}

export const channelKindOf = (channel: string): ChannelKind =>
  channel === "assistant" ? "assistant" : channel.startsWith("api") ? "api" : "mcp";

/** Strictest first: read only, draft every write, the tiers. */
const strictness = (mode: ChannelMode) => channelModes.indexOf(mode);
const strictest = (modes: readonly ChannelMode[]): ChannelMode =>
  [...modes].sort((a, b) => strictness(a) - strictness(b))[0] ?? "default";
const loosest = (modes: readonly ChannelMode[]): ChannelMode =>
  [...modes].sort((a, b) => strictness(b) - strictness(a))[0] ?? "default";

const effectRank: Record<PermissionEffect, number> = { act: 0, draft: 1, deny: 2 };
const layerRank: Record<RecordedLayer, number> = {
  builtin: 0,
  organization: 1,
  project: 2,
  person: 3,
};

/** The reasons the Organization alone may set to act: a 2b write that removes or cannot be undone. */
const loosenable: readonly DraftReason[] = ["removes", "irreversible"];

/** Whether the built-in rule set lets an Organization `act` rule loosen this act. */
const mayLoosen = (act: Pick<Act, "tier" | "assistant" | "tierReasons" | "findings">) =>
  act.tier === 2 &&
  act.assistant === "draft" &&
  act.findings.length === 0 &&
  act.tierReasons.length > 0 &&
  act.tierReasons.every((r) => loosenable.includes(r));

/** Whether a rule's scope reaches the act; a rule names registry names and fields, never text. */
function ruleMatches(rule: StoredRule, act: Act): boolean {
  if (rule.unreadable) return rule.effect !== "act";
  if (rule.layer === "project" && rule.projectId !== act.projectId) return false;
  const operation = rule.operations.some(
    (o) => o === "*" || o === act.operation || o === `group:${act.group}`,
  );
  const kind = channelKindOf(act.channel);
  const channel =
    rule.channels.length === 0 || rule.channels.some((c) => c === kind || c === act.channel);
  const process =
    rule.processes.length === 0 || (act.process !== null && rule.processes.includes(act.process));
  const field = rule.fields.length === 0 || rule.fields.some((f) => act.fields.includes(f));
  return operation && channel && process && field;
}

/** The mode in force for the act's channel, and the stored row that set it, if any. */
export function modeInForce(
  modes: readonly StoredMode[],
  projectId: string | null,
): { mode: ChannelMode; from: StoredMode | null } {
  const organization = modes.find((m) => m.layer === "organization");
  const allowed = organization?.modes.length ? organization.modes : channelModes;
  const choices = modes.filter(
    (m) => m.layer === "person" || (m.layer === "project" && m.projectId === projectId),
  );
  // A choice outside the allowed set is read as the strictest it could mean: never looser than the
  // Organization's loosest mode, so a set narrowed later still binds (fail closed).
  const floor = loosest(allowed);
  const candidates = [
    { mode: floor, from: organization ?? null },
    ...choices.map((m) => ({ mode: m.modes[0] ?? floor, from: m })),
  ];
  const mode = strictest(candidates.map((c) => c.mode));
  const from = candidates.find((c) => c.mode === mode)?.from ?? null;
  return { mode, from };
}

/** What a mode does to a write: refuse it, draft it, or leave it to the tiers and rules. */
function modeEffect(mode: ChannelMode, act: Act): PermissionEffect | null {
  if (mode === "read_only") return "deny";
  if (mode === "draft_all" && act.tier > 1) return "draft";
  return null;
}

const refOf = (rule: StoredRule): RuleRef => ({
  kind: "rule",
  layer: rule.layer,
  id: rule.ruleId,
  version: rule.version,
  effect: rule.effect,
});

/**
 * Decides one write of the assistant or an outside client. The built-in rule set (the tiers and
 * the findings) always matches; the mode in force and every matching rule join it; the strictest
 * effect wins, deny before draft before act, and an Organization `act` rule loosens only a 2b
 * removal or a write that cannot be undone. Tier 4 is a person's act under every combination.
 */
export function decide(
  act: Act,
  rules: readonly StoredRule[],
  modes: readonly StoredMode[],
): PermissionDecision {
  const reasons = [...new Set([...act.tierReasons, ...act.findings])];
  const builtin: RuleRef = {
    kind: "builtin",
    layer: "builtin",
    id: reasons[0] ?? `tier-${act.tier}`,
    version: BUILTIN_VERSION,
    effect: reasons.length > 0 ? "draft" : "act",
  };
  const matched: RuleRef[] = [builtin];
  const { mode, from } = modeInForce(modes, act.projectId);
  const byMode = modeEffect(mode, act);
  if (byMode)
    matched.push({
      kind: "mode",
      layer: from?.layer ?? "builtin",
      id: from?.id ?? `mode-${mode}`,
      version: 1,
      effect: byMode,
    });
  const ruled = rules.filter((r) => ruleMatches(r, act)).map(refOf);
  matched.push(...ruled.sort((a, b) => layerRank[a.layer] - layerRank[b.layer]));
  const loosener =
    builtin.effect === "draft" && act.tier !== 4 && mayLoosen(act)
      ? ruled.find((r) => r.layer === "organization" && r.effect === "act")
      : undefined;
  // The refs that bind: every one but `act` rules, and the built-in's draft unless loosened.
  const binding = matched.filter(
    (r) => r.effect !== "act" && !(r === builtin && loosener !== undefined),
  );
  const top = binding.sort((a, b) => effectRank[b.effect] - effectRank[a.effect])[0];
  if (!top) return { effect: "act", why: [], rule: loosener ?? builtin, matched };
  const why: DraftReason[] =
    top.effect === "deny"
      ? []
      : [
          ...(builtin.effect === "draft" && !loosener ? reasons : []),
          ...(binding.some((r) => r !== builtin && r.effect === "draft")
            ? (["permission"] as const)
            : []),
        ];
  return { effect: top.effect, why, rule: top, matched };
}

/**
 * Why a rule a lower layer saves would loosen what the layer above set, as DECISIONS.md words it
 * ("The organization drafts Create share. A project can draft or deny it."), or null when it only
 * tightens. Only the Organization may loosen, and only a 2b removal or a write that cannot be
 * undone; nothing loosens a tier 3 or tier 4 act.
 */
export function looseningRefusal(
  rule: Pick<StoredRule, "layer" | "effect">,
  acts: readonly Act[],
): string | null {
  if (rule.effect !== "act") return null;
  if (rule.layer !== "organization") {
    const act = acts[0];
    const what = act ? operationLabel(act.operation) : "This";
    const above =
      act && act.tierReasons.length > 0
        ? `The organization drafts ${what}.`
        : `${what} already acts.`;
    return `${above} A ${rule.layer === "project" ? "project" : "person"} can draft or deny it.`;
  }
  const fixed = acts.find((a) => a.tierReasons.length > 0 && !mayLoosen(a));
  if (!fixed) return null;
  return `Nothing loosens ${operationLabel(fixed.operation)}: ${fixedReason(fixed)}`;
}

/** Why the built-in rule set holds an act for good, as the end of a sentence. */
function fixedReason(act: Act): string {
  if (act.tier === 4) return "only a person decides a review or an approval.";
  if (act.tier === 3) return "a command waits for a person.";
  const reason = act.tierReasons.find((r) => !loosenable.includes(r));
  return reason
    ? `${whySentence[reason].replace(/\.$/, "").toLowerCase()}.`
    : "it waits for a person.";
}

/** An operation's name as the product writes it: "create-share" reads "Create share". */
const operationLabel = (name: string) =>
  `${name.charAt(0).toUpperCase()}${name.slice(1).replaceAll("-", " ")}`;

export const whySentence = draftReasonSentences;

/** Each layer as a sentence names it. Exhaustive; a test holds each to one word. */
export const layerWords: Record<RecordedLayer, string> = {
  builtin: "OfRecord",
  organization: "the organization",
  project: "the project",
  person: "you",
};

/**
 * Where each effect is recorded (ADR 0013, section 9, What decided each act is recorded): an act
 * by the audit entry `client.acted`, a Draft by its own row and `draft.made`, a refusal by
 * `client.refused`. Exhaustive with no default; a test holds each effect to one record, as Gemini
 * once logged "Allow for all future sessions" as a rejection because a switch fell to its default.
 */
export const effectRecord = {
  act: "client.acted",
  draft: "draft.made",
  deny: "client.refused",
} as const satisfies Record<PermissionEffect, string>;

/** What decided an act, as the end of a sentence: "under a rule of the project". */
export function decidedBy(rule: RuleRef): string {
  if (rule.kind === "builtin") return "OfRecord's tiers";
  if (rule.kind === "mode")
    return rule.layer === "person" ? "your own mode" : `the mode ${layerWords[rule.layer]} set`;
  return rule.layer === "person" ? "your own rule" : `a rule of ${layerWords[rule.layer]}`;
}

/** The decision as one sentence, for the "explain" read and a refusal. */
export function decisionSentence(decision: PermissionDecision, operation: string): string {
  const what = operationLabel(operation);
  const by = decidedBy(decision.rule);
  if (decision.effect === "act") return `${what} acts, under ${by}.`;
  if (decision.effect === "deny") return `${what} is refused, under ${by}.`;
  return `${what} is drafted for you to send, under ${by}.`;
}
