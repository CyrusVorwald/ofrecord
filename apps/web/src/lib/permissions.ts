import {
  type ChannelKind,
  type ChannelMode,
  channelKinds,
  channelModes,
} from "@ofrecord/schemas/lists";
import { operationTitle } from "@ofrecord/schemas/operation-text";
import { type OperationName, operations } from "@ofrecord/schemas/operations";
import type { Input, Output } from "./api";
import { byName } from "./order";

/** One choice a picker offers, by its value, its label and its group, as `ChipPicker` takes it. */
interface Choice {
  value: string;
  label: string;
  group?: string;
}

// The words the Permissions page and Connected clients use for permission rules, modes, and
// channels (ADR 0013, section 9), so a rule reads as a sentence and no machine name reaches a person.

type Rule = Output<"list-permission-rules">["rules"][number];
type Explained = Output<"explain-permission">;
type Effect = Rule["effect"];
/** An allowed client as `list-oauth-clients` lists it: its name and the channel it is recorded on. */
export interface ClientName {
  name: string;
  channel: string;
  revoked_at: string | null;
}
/** A project by its id and name, as `list-projects` lists it. */
export interface ProjectName {
  id: string;
  name: string;
}

/** Each kind of channel as a choice names it. */
const channelWords: Record<ChannelKind, string> = {
  assistant: "The assistant",
  mcp: "MCP clients",
  api: "API clients",
  app: "Apps",
};

/** A kind of channel as a choice or a row names it: "MCP clients". */
export const channelKindWords = (kind: ChannelKind): string => channelWords[kind];

/** Whether a kind is the Apps', which act as themselves: no person mode, and never draft every write. */
const isApps = (kind: ChannelKind) => kind === "app";

/** The kinds a person chooses a mode for: every kind but Apps, which never act as a person. */
export const personKinds = (): ChannelKind[] => channelKinds.filter((k) => !isApps(k));

/** The modes a kind may take, strictest first: an App has no person to send a draft, so no draft every write. */
export const modesFor = (kind: ChannelKind): ChannelMode[] =>
  channelModes.filter((m) => !(isApps(kind) && m === "draft_all"));

/** Each mode as a choice names it. */
export const modeWords: Record<ChannelMode, string> = {
  read_only: "Read only",
  draft_all: "Draft every write",
  default: "Act on safe writes",
};

const or = new Intl.ListFormat("en", { type: "disjunction" });
const and = new Intl.ListFormat("en", { type: "conjunction" });
const lower = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

/**
 * The modes the organization offers as the loosest of them: the set is every mode up to it,
 * strictest first, since a lower layer only tightens. Null when the stored set is not such a run.
 */
export function loosestOffered(kind: ChannelKind, offered: readonly ChannelMode[]) {
  const modes = modesFor(kind);
  const loosest = modes.filter((m) => offered.includes(m)).at(-1);
  if (!loosest) return null;
  const run = offeredUpTo(kind, loosest);
  return run.length === offered.length && run.every((m) => offered.includes(m)) ? loosest : null;
}

/** Every mode of a kind up to `loosest`, strictest first: what the organization offers. */
export const offeredUpTo = (kind: ChannelKind, loosest: ChannelMode): ChannelMode[] => {
  const modes = modesFor(kind);
  return modes.slice(0, modes.indexOf(loosest) + 1);
};

/** "Members and projects may choose read only or draft every write." */
export const offeredSentence = (offered: readonly ChannelMode[]): string =>
  `Members and projects may choose ${or.format(offered.map((m) => lower(modeWords[m])))}.`;

/**
 * An operation, or a rule's every or group of operations, as a person reads it: `follow-case` is
 * "Follow case" and `claim-assignment` "Assign to me", by the one title the API and MCP give it
 * (`operationTitle`; final review S10, I13).
 */
export const ruleOperationWords = (name: string): string => {
  if (name === "*") return "every operation";
  if (name.startsWith("group:")) return `the ${name.slice(6).replaceAll("-", " ")} operations`;
  return operationTitle(name);
};

/** The registry's writes, which a rule or a check names, each by its words, in the words' order. */
export const writeOperations = (): Choice[] =>
  (Object.keys(operations) as OperationName[])
    .filter((name) => operations[name].method !== "GET")
    .map((name) => ({ value: name, label: ruleOperationWords(name) }))
    .sort((a, b) => byName(a.label, b.label));

/** A slug as words, for a client or an App no list names: `claude-code` is "claude code". */
const slugWords = (slug: string) => slug.replaceAll("-", " ");

/** Each kind as one channel of it names it, in a choice or a rule's sentence. */
const anyWords: { [K in ChannelKind]: string } & { app?: string } = {
  assistant: "The assistant",
  mcp: "Any MCP client",
  api: "Any API client",
  app: "Any App",
};

/** Whether a channel is one kind's, rather than one client's. */
const isKind = (channel: string): channel is ChannelKind =>
  (channelKinds as readonly string[]).includes(channel);

/**
 * A channel as a choice names it: a kind by its words, "Any MCP client"; one client by its name,
 * "Claude Code"; an App by its slug in words.
 */
export function channelWordsOf(channel: string, clients: readonly ClientName[]): string {
  if (isKind(channel)) return (anyWords as Record<string, string>)[channel] ?? channel;
  const client = clients.find((c) => c.channel === channel);
  if (client) return client.name;
  return slugWords(channel.slice(channel.indexOf(":") + 1));
}

/** The channels a rule or a check may name: each kind, then each client still allowed, by name. */
export const channelOptions = (clients: readonly ClientName[]): Choice[] => [
  ...channelKinds.map((k) => ({ value: k as string, label: channelWordsOf(k, clients) })),
  ...clients.filter((c) => c.revoked_at === null).map((c) => ({ value: c.channel, label: c.name })),
];

/** What an effect does, as the start of a rule's sentence. */
const effectVerbs: Record<Effect, string> = { act: "Allows", draft: "Drafts", deny: "Refuses" };

/**
 * A rule as one plain sentence: "Refuses Follow case through Claude Code", with the processes and
 * fields it is limited to, and "through any client" when it names no channel.
 */
export function ruleSentence(rule: Rule, clients: readonly ClientName[]): string {
  const what = and.format(rule.operations.map(ruleOperationWords));
  const through =
    rule.channels.length === 0
      ? "through any client"
      : `through ${or.format(rule.channels.map((c) => channelWordsOf(c, clients)).map(nameOrLower))}`;
  const processes = rule.processes.length ? ` in ${or.format(rule.processes.map(slugWords))}` : "";
  const fields = rule.fields.length
    ? ` when it sets ${or.format(rule.fields.map((f) => f.replaceAll("_", " ")))}`
    : "";
  return `${effectVerbs[rule.effect]} ${what} ${through}${processes}${fields}`;
}

/** A kind's words run lowercase mid-sentence; a client's name keeps its capitals. */
const nameOrLower = (words: string) =>
  words === "The assistant" || words.startsWith("Any ") ? lower(words) : words;

/** Where a rule is set, by name: the organization, its Project by name, or the reader's own. */
export function ruleLayerWords(rule: Rule, projects: readonly ProjectName[]): string {
  if (rule.layer === "organization") return "Organization";
  if (rule.layer === "person") return "Only you";
  return projects.find((p) => p.id === rule.project_id)?.name ?? "A project";
}

/** What an effect does to the operation checked, at the end of its sentence. */
const effectEnds: Record<Effect, string> = {
  act: "acts",
  draft: "is drafted for you to send",
  deny: "is refused",
};

/**
 * The check's answer as a sentence that names the deciding rule by its name, which the server's
 * sentence cannot, since it reads a rule's layer and not its name; otherwise the server's sentence,
 * with the rules that matched but did not decide named after it.
 */
export function explainSentence(
  answer: Explained,
  operation: string,
  rules: readonly Rule[],
): string {
  const named = (id: string) => rules.find((r) => r.rule_id === id)?.name;
  const decider = answer.rule.kind === "rule" ? named(answer.rule.id) : undefined;
  if (decider)
    return `${ruleOperationWords(operation)} ${effectEnds[answer.effect]}, under the rule ${decider}.`;
  const others = answer.matched
    .filter((r) => r.kind === "rule")
    .map((r) => named(r.id))
    .filter((n): n is string => n !== undefined);
  return others.length
    ? `${answer.sentence} Rules that matched: ${and.format(others)}.`
    : answer.sentence;
}

/** An allowed client's channel in words: "MCP client" or "API client". */
export const clientKindWords = (channel: string): string =>
  channel.startsWith("api:") ? "API client" : "MCP client";

/** An act a rule's author expects it to decide one way, checked by the server when the rule is saved. */
export type RuleExample = Rule["examples"][number];

/** A rule being written: its fields, where it is set, and its examples, or none yet to follow its first operation. */
export interface RuleDraft {
  name: string;
  effect: Effect;
  operations: string[];
  channels: string[];
  /** `organization`, `person`, or a Project's id. */
  place: string;
  /** Null while the reader has not written one: the example follows the rule's first operation and channel. */
  examples: RuleExample[] | null;
}

/** Where a rule is set, as the form's place: `organization`, `person`, or its Project's id. */
const placeOf = (rule: Rule): string =>
  rule.layer === "project" ? (rule.project_id ?? "organization") : rule.layer;

/** A draft from a saved rule, to edit, or an empty one, refusing, to add. */
export const ruleDraft = (rule: Rule | undefined, place: string): RuleDraft =>
  rule
    ? {
        name: rule.name,
        effect: rule.effect,
        operations: rule.operations,
        channels: rule.channels,
        place: placeOf(rule),
        examples: rule.examples.length ? rule.examples : null,
      }
    : { name: "", effect: "deny", operations: [], channels: [], place, examples: null };

/**
 * The example a rule gets until the reader writes one: its first operation the registry names,
 * through its first channel or any MCP client, expected to get the rule's own effect.
 */
function followingExample(draft: RuleDraft): RuleExample | null {
  const operation = draft.operations.find((o) => o !== "*" && !o.startsWith("group:"));
  return operation
    ? { operation, channel: draft.channels[0] ?? "mcp", expect: draft.effect }
    : null;
}

/** The examples a draft saves: those written, or the one that follows the rule. */
export const examplesOf = (draft: RuleDraft): RuleExample[] => {
  const following = followingExample(draft);
  return draft.examples ?? (following ? [following] : []);
};

/**
 * `save-permission-rule`'s input for a draft: a new version of `rule` when one is edited, based on
 * `rule`'s own version, keeping what the page does not edit (its processes, fields, and judge);
 * each example in the rule's Project. The editor passes the rule as it opened on it.
 */
export function ruleInput(draft: RuleDraft, rule?: Rule): Input<"save-permission-rule"> {
  const layer =
    draft.place === "organization" || draft.place === "person" ? draft.place : "project";
  const projectId = layer === "project" ? draft.place : undefined;
  const process = rule?.processes[0];
  return {
    ...(rule ? { rule_id: rule.rule_id, base_version: rule.version } : {}),
    layer,
    ...(projectId ? { project_id: projectId } : {}),
    effect: draft.effect,
    name: draft.name.trim(),
    operations: draft.operations,
    channels: draft.channels,
    ...(rule
      ? { processes: rule.processes, fields: rule.fields, judge_required: rule.judge_required }
      : {}),
    examples: examplesOf(draft).map((e) => ({
      ...(projectId ? { project_id: projectId } : {}),
      ...(process ? { process } : {}),
      ...e,
    })),
  };
}
