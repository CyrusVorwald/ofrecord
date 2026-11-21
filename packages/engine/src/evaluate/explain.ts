import type {
  Action,
  Applicability,
  ConditionEvaluation,
  DecisionRef,
  OutcomeEffect,
  Requirement,
  RequirementEvaluation,
  RuleTable,
  Stage,
  StageEvaluation,
} from "@ofrecord/schemas";
import { formatNumber, groupDigits, type NumberFormat } from "@ofrecord/schemas/number-format";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { localDay } from "../calendar.ts";
import { dayOf, isDateLiteral, lastDay, parseDay } from "../dates.ts";
import { needsRationale, reading } from "../definition.ts";
import { deadlineWords } from "../definition-sentences.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { CaseState, Decision } from "../state.ts";
import { isActive, isPending, isWorkable } from "../status.ts";
import {
  anyoneWith,
  appliesToEveryCase,
  appliesWhen,
  capitalize,
  count,
  daysSince,
  describeApplicability,
  formatDate,
  joinNames,
  onDay,
  renderLiteral,
  stop,
  tableNames,
  theMilestone,
  theStage,
} from "../text.ts";
import { barredRefusal } from "./actions.ts";
import { factOf, literalsOf, settling, tableResult } from "./applicability.ts";
import { heldFor, heldWords } from "./code-holds.ts";
import { type ConditionLink, isMet, provideOf, verifyOf } from "./conditions.ts";
import { satisfyingDecisions, supersededAt, type Trigger } from "./decisions.ts";
import { delegationSentence, delegatorsOf } from "./delegations.ts";
import { evidenceLabel, the } from "./evidence.ts";
import {
  actorName,
  dependencyNames,
  milestoneName,
  NO_ONE_ABLE,
  nameOrId,
  noOneInvitedSentence,
  partyOf,
  requirementName,
  uninvitedPartyOf,
  waitsFor,
} from "./names.ts";
import type { Pause } from "./pauses.ts";
import { policiesInForce } from "./policies.ts";
import { analyze, type CaseAnalysis, type RequirementAnalysis, waitingOn } from "./requirements.ts";

export const decisionRef = (d: Decision): DecisionRef => ({
  id: d.id,
  actorId: d.actorId,
  deciderId: d.deciderId,
  outcome: d.outcome,
  at: d.at.toISOString(),
});

/**
 * "Sam Lee chose Approve on 1 May 2026."; "Lee Park chose Approve for Sam Lee on 1 May 2026.", to
 * Sam Lee as the reader "Lee Park chose Approve for you on 1 May 2026."; to Sam Lee deciding for
 * himself, "You chose Approve on 1 May 2026." A reconfirmation chose no Outcome: "Sam Lee
 * reconfirmed the decision on 1 May 2026."
 */
export function decisionSentence(
  actors: Record<string, string>,
  d: Pick<Decision, "actorId" | "deciderId" | "outcome" | "at"> & Partial<Pick<Decision, "kind">>,
  reader?: string,
  /** The case calendar's zone, which the day is named in; UTC when absent. */
  timeZone?: string,
): string {
  const by = capitalize(actorName(actors, d.actorId, reader));
  const act = d.kind === "reconfirm" ? "reconfirmed the decision" : `chose ${d.outcome}`;
  const behalf = d.deciderId === d.actorId ? "" : ` for ${actorName(actors, d.deciderId, reader)}`;
  return `${by} ${act}${behalf} on ${formatDate(d.at, timeZone)}.`;
}

/** Why a Requirement applies, does not apply, was added, or was removed. */
export function whyRequired(
  a: RequirementAnalysis,
  state: CaseState,
  now: Date,
  reader?: string,
): string {
  const name = a.spec.name;
  const cites = [...(a.spec.cites ?? []), ...a.spec.tables.flatMap((t) => t.cites ?? [])];
  const { versions, missing } = policiesInForce(state, [...new Set(cites)], now);
  const policyNames = [
    ...versions.map((p) => p.name),
    ...missing.map((m) => `${m} (no version in force today)`),
  ];
  if (a.removedBy) {
    const { by, at, reason } = a.removedBy;
    return `${name} was removed by ${actorName(state.names.actors, by, reader)}${onDay(at, reason, state.calendar?.timeZone)}`;
  }
  const when = a.spec.appliesWhen;
  if (!when) {
    const added =
      a.addedBy && !a.addedBy.byMigration
        ? `${name} was added by ${actorName(state.names.actors, a.addedBy.by, reader)}${onDay(a.addedBy.at, a.addedBy.reason, state.calendar?.timeZone)}`
        : appliesToEveryCase(name, policyNames);
    return a.spec.description ? `${added} ${a.spec.description}` : added;
  }
  return applicabilitySentence(a, when, state, policyNames);
}

/**
 * The words of a Requirement's Condition (2; docs/case-model.md, Evaluation): who set it on which
 * Requirement, naming the Actor acted for, "Ana Ruiz set a condition on Legal review on 3 May
 * 2026: Provide the insurance certificate."; what it blocks, "It blocks the Approved milestone
 * until it is met."; why it is withdrawn, after a name; and why the Requirement is required, the
 * owner's with the hint and what it blocks.
 */
export function conditionWords(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
) {
  const { id, decision, blocks } = a.condition as ConditionLink;
  const by = capitalize(actorName(state.names.actors, decision.deciderId, reader));
  const on = requirementName(analysis, decision.requirementId);
  const set = `${by} set a condition on ${on} on ${formatDate(decision.at, state.calendar?.timeZone)}: ${stop(requirementName(analysis, provideOf(id)))}`;
  const what =
    "closure" in blocks
      ? "the end of the case"
      : theMilestone(milestoneName(analysis, blocks.milestone));
  const at = supersededAt(state, decision);
  const blocking = `It blocks ${what} until it is met.`;
  // The owner's says the hint, and while not withdrawn what it blocks.
  const owners = [set, a.spec.description, a.applies && blocking];
  return {
    set,
    blocks: blocking,
    withdrawn: at
      ? `was withdrawn on ${formatDate(at, state.calendar?.timeZone)}, when the decision that set it was superseded`
      : `is withdrawn while ${on} does not apply`,
    why: a.id === provideOf(id) ? owners.filter(Boolean).join(" ") : set,
  };
}

/**
 * A fact's value in a decision's sentence: a number by the one formatter every surface uses, an
 * amount exact with its currency and a number at its Attribute's decimal places, as the service
 * names them (I18-2); any other literal as it renders.
 */
const factText = (fact: unknown, format: NumberFormat | undefined) =>
  typeof fact === "number" ? formatNumber(fact, format) : renderLiteral(fact);

/** Why a Requirement with `appliesWhen` applies or not: the rule, the facts that settle it, and what each table it reads gave. */
function applicabilitySentence(
  a: RequirementAnalysis,
  when: Applicability,
  state: CaseState,
  policies: string[],
): string {
  const name = a.spec.name;
  const rule = describeApplicability(when, {
    attributes: state.names.attributes,
    tables: tableNames(a.spec.tables),
  });
  const tests = settling(when, state.facts, a.spec.tables);
  const { tables: read } = reading(tests, a.spec.tables);
  // When it applies, a table's facts are those that settled it; when not, every input, since none caused it.
  const { reads } = reading(tests, a.applies ? read.map((t) => settledBy(t, state)) : read);
  // A fact a test or a rule compares with a day is said as its day.
  const dated = (slug: string) =>
    [
      ...tests.flatMap((x) => ("attribute" in x && x.attribute === slug ? [x.is] : [])),
      ...read.flatMap((t) =>
        t.rules.flatMap((r) => r.when.filter((_, j) => t.inputs[j]?.attribute === slug)),
      ),
    ].some((is) => literalsOf(is).some(isDateLiteral));
  const facts = reads.map((slug) => {
    const fact = factOf(state.facts, slug);
    const day = dated(slug) ? dayOf(fact) : undefined;
    return `${nameOrId(state.names.attributes, slug)} is ${day === undefined ? factText(fact, state.names.formats?.[slug]) : formatDate(new Date(day))}`;
  });
  const rules = read.flatMap((t) => ruleSentences(t, state)).join(" ");
  const said = a.applies
    ? `${appliesWhen(name, rule, policies)} ${joinNames(facts)}.`
    : `${name} does not apply because ${joinNames(facts)}. It applies only when ${rule}.`;
  return rules ? `${said} ${rules}` : said;
}

/**
 * A rule table that settled a Requirement's applying, with only the inputs its matched rules test,
 * or every input when none matched or they test none (docs/case-model.md, Evaluation). It has a
 * result, since a table with none settles no Requirement's applying.
 */
function settledBy(t: RuleTable, state: CaseState): RuleTable {
  const { rules } = tableResult(t, state.facts);
  const matched = t.rules.filter((_, i) => rules.includes(i));
  const inputs = t.inputs.filter((_, j) => matched.some((rule) => rule.when[j] !== "-"));
  return inputs.length === 0 ? t : { ...t, inputs };
}

/**
 * What a rule table gave, for "why this is required": its result and the rules that gave it, each
 * with its reason; the otherwise when none matched; or why it has no result.
 */
function ruleSentences(t: RuleTable, state: CaseState): string[] {
  const { result, rules } = tableResult(t, state.facts);
  const numbers = joinNames(rules.map((i) => String(i + 1)));
  if (result === undefined)
    return [
      `${t.name} has no result: rules ${numbers} match${t.hit === "any" ? " with different results" : ", and only one may"}.`,
    ];
  if (rules.length === 0)
    return [`No rule of ${t.name} matched, so it is ${renderLiteral(result)}.`];
  const gave = Array.isArray(result)
    ? joinNames(result.map(renderLiteral)) || "not set"
    : renderLiteral(result);
  return [
    `${t.name} is ${gave}: ${rules.length > 1 ? "rules" : "rule"} ${numbers} matched.`,
    ...rules.flatMap((i) => (t.rules[i]?.reason ? [stop(t.rules[i].reason)] : [])),
  ];
}

/** "The quote changed after Sam Lee decided Budget review on 1 May 2026." */
export function triggerSentence(
  t: Trigger,
  d: Decision,
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string {
  const after = `after ${actorName(state.names.actors, d.deciderId, reader)} decided ${a.spec.name} on ${formatDate(d.at, state.calendar?.timeZone)}`;
  switch (t.kind) {
    case "evidence": {
      const item = analysis.evidence.byId.get(t.evidenceId);
      const label = item ? evidenceLabel(item, state.names) : { text: "evidence", named: false };
      return `${the(label)} changed ${after}.`;
    }
    case "fact":
      return `${nameOrId(state.names.attributes, t.attribute)} changed ${after}.`;
    case "dependency":
      return `${requirementName(analysis, t.requirementId)} was ${t.change.kind === "returned" ? "returned" : "reopened"} ${after}.`;
    default:
      return `The process changed ${after}.`;
  }
}

/** "1 of 2 reviews; 1 pending"; empty when one decision is all that is needed. */
export function remaining(a: RequirementAnalysis): RequirementEvaluation["remaining"] {
  const needed = a.decisions.needed;
  const decided = Math.min(a.decisions.deciders.size, needed);
  const pending = isWorkable(a.status) ? Math.max(0, needed - decided) : 0;
  const sentence =
    needed > 1
      ? `${groupDigits(String(decided))} of ${count(needed, a.spec.kind)}; ${groupDigits(String(pending))} pending`
      : "";
  return { needed, decided, pending, sentence };
}

/**
 * How the people asked for one Requirement are joined, decided once for every surface by how many
 * decisions it still needs (`pending`): "or" when one more decision settles it ("Sam Lee or Rowan
 * Reviewer"), "and" when each one named must decide ("Sam Lee and Rowan Reviewer"), and plainly
 * how many when some but not all must ("2 of Ada Approver, Sam Lee, and Lee Park").
 */
function joinAsked(named: string[], pending: number): string {
  if (named.length < 2 || pending <= 1) return joinNames(named, "or");
  if (pending >= named.length) return joinNames(named);
  return `${pending} of ${joinNames(named)}`;
}

/**
 * The decisions a Requirement still needs, from its rule and how many have decided, as a list row
 * knows them: one for `any`, the rest of `atLeast`, and every one asked for `all`.
 */
export const pendingOf = (
  satisfiedBy: Requirement["satisfiedBy"] | undefined,
  decided: number,
): number => {
  if (!satisfiedBy || "any" in satisfiedBy) return 1;
  if ("atLeast" in satisfiedBy) return Math.max(1, satisfiedBy.atLeast - decided);
  return Number.MAX_SAFE_INTEGER;
};

/**
 * Whom a Requirement waits on, the one wording for the Case page and a list row: the Actors asked,
 * the reader first as "you", then the pools' Roles, joined by `joinAsked` from the decisions it
 * still needs (`pending`, one unless said): "Sam Lee or Rowan Reviewer"; to Ada Approver, "you or
 * Sam Lee"; a pool, "anyone with the Approver role", or several, "anyone with the Approver or
 * Finance role", and to a reader one asks, "you or anyone else with the Approver role". A list row
 * knows only the Actors its open Assignments name, the Roles of the pools that ask someone, whether
 * a pool asks the reader (`poolAsksReader`), and its rule with how many have decided.
 * Null when it waits on no one.
 */
function waitingOnWords(input: {
  actorIds: readonly string[];
  /** The Roles whose pool it asks, any order; none when it asks no pool. */
  roles: readonly string[];
  poolAsksReader: boolean;
  reader?: string | undefined;
  actors: Record<string, string>;
  /** The decisions it still needs; one unless said. */
  pending?: number | undefined;
}): string | null {
  const { actorIds, reader, actors } = input;
  const ids = [...actorIds].sort((x, y) => Number(y === reader) - Number(x === reader));
  const named = ids.map((id) => actorName(actors, id, reader));
  const pooled = input.poolAsksReader && reader !== undefined && !actorIds.includes(reader);
  if (pooled) named.unshift("you");
  if (input.roles.length) named.push(anyoneWith([...input.roles].sort(byCodeUnit), pooled));
  return named.length ? joinAsked(named, input.pending ?? 1) : null;
}

/** The Case page's "No one is currently able to act on Budget review." */
export const noOneAble = (names: string): string => `${capitalize(NO_ONE_ABLE)} ${names}.`;

/** A list row's "waiting on you or Sam Lee", which follows the Requirement's name. */
export const waitingOnPhrase = (input: Parameters<typeof waitingOnWords>[0]): string => {
  const who = waitingOnWords(input);
  return who ? `waiting on ${who}` : `${NO_ONE_ABLE} this`;
};

/**
 * The short form of `waitingOnPhrase` that a table cell or a one-line row shows, from the same
 * input, the full sentence kept on the Case and in the row's tooltip: "You", "Ada Approver",
 * "Approver role", "You or the Approver role", "Ada Approver or 2 others" (where each must decide,
 * "Ada Approver and 2 others"), "No one". The reader
 * leads; past two people, the first and how many more; a pool is its Role, never counted as a
 * person: "Ada Approver, 2 others, or the Approver role".
 */
export const waitingOnShort = (
  input: Parameters<typeof waitingOnWords>[0],
  /**
   * How the people join: "or" where one more decision settles it, else "and", from the decisions
   * it still needs as `joinAsked` decides the full sentence's (`pending`, one unless said).
   */
  conjunction = (input.pending ?? 1) <= 1 ? "or" : "and",
): string => {
  const { actorIds, reader, actors } = input;
  const role = input.roles.length ? joinNames([...input.roles].sort(byCodeUnit), "or") : null;
  const ids = [...actorIds].sort((x, y) => Number(y === reader) - Number(x === reader));
  const people = ids.map((id) => actorName(actors, id, reader));
  if (input.poolAsksReader && reader !== undefined && !actorIds.includes(reader))
    people.unshift("you");
  const [first, ...rest] = people;
  const named = first && rest.length >= 2 ? [first, count(rest.length, "other")] : people;
  if (role === null) return named.length ? capitalize(joinNames(named, conjunction)) : "No one";
  return named.length
    ? capitalize(joinNames([...named, `the ${role} role`], conjunction))
    : `${capitalize(role)} role`;
};

/** Why no one can act on a Requirement a list row shows, as the service found it. */
export type NoOneAbleCause =
  | { kind: "no_holder"; role: string }
  | { kind: "starter_only"; role: string; starter: string }
  | { kind: "barred"; role: string | null }
  /** A Party is asked and has no one invited: the evaluation's own sentence says so. */
  | { kind: "uninvited"; sentence: string };

/**
 * What a Project admin would fix where no one can act: "No one holds the Program officer role.",
 * "No one with the Requester role may read this case, which Expense sync started.", "Everyone
 * asked with the Approver role has decided or is kept out by separation of duties."
 */
export function noOneAbleCause(cause: NoOneAbleCause): string {
  switch (cause.kind) {
    case "no_holder":
      return `No one holds the ${cause.role} role.`;
    case "starter_only":
      return `No one with the ${cause.role} role may read this case, which ${cause.starter} started.`;
    case "uninvited":
      return cause.sentence;
    default:
      return cause.role
        ? `Everyone asked with the ${cause.role} role has decided or is kept out by separation of duties.`
        : "Everyone asked has decided or is kept out by separation of duties.";
  }
}

/**
 * Who may fix a Requirement no one can act on, for a reader who may not: "Someone who manages
 * assignments in Purchasing can reassign Quote." The Case page says it under the
 * engine's "No one is currently able to act on" sentence, where a manager sees Reassign instead.
 */
export const whoMayReassign = (project: string, requirement: string): string =>
  `Someone who manages assignments in ${project} can reassign ${requirement}.`;

/**
 * Whom a Requirement waits on as the evaluation reads it, whoever sets an access code in place of
 * the people whose ask waits for it (wave 7); null when no one can decide it.
 */
const whoIsAsked = (a: RequirementAnalysis, state: CaseState, reader?: string): string | null =>
  heldWords(a, state, waitingOn(a), reader) ??
  waitingOnWords({
    actorIds: waitingOn(a),
    roles: [],
    poolAsksReader: false,
    reader,
    actors: state.names.actors,
    pending: remaining(a).pending,
  });

/** The most people `whoDecides` names before it counts the rest: Brex's "X or 10 others". */
const NAMED_DECIDERS = 5;

/** `names` as a list says them, the first four and "N others" past five. */
const foldNames = (names: string[]): string[] =>
  names.length > NAMED_DECIDERS
    ? [...names.slice(0, NAMED_DECIDERS - 1), count(names.length - NAMED_DECIDERS + 1, "other")]
    : names;

/** The rule over who is left: "Any one of …", "2 of …", "Each of …", or the one name. */
const ruleOf = (pending: number, left: number, names: string[]) =>
  pending === 1
    ? left === 1
      ? `${capitalize(names[0] as string)} can decide.`
      : `Any one of ${joinNames(names, "or")} can decide.`
    : pending < left
      ? `${pending} of ${joinNames(names)} must decide.`
      : `Each of ${joinNames(names)} must decide.`;

/** `rule` after a lead-in: its first word lowered unless it is a name ("You" stays "you"). */
const lowerFirst = (rule: string) =>
  /^(Any|Each)\b/.test(rule) || rule.startsWith("You ")
    ? (rule[0] ?? "").toLowerCase() + rule.slice(1)
    : rule;

/** The Role a step asks by, while it asks no one beside the Role's holders; null otherwise. */
const poolRole = (a: RequirementAnalysis): string | null =>
  "role" in a.spec.assignment && !a.reassignment && !a.escalated && !a.fallback
    ? a.spec.assignment.role
    : null;

/**
 * The rule a Requirement is decided by and who may still decide it, said above the conditions where
 * the decision is made, as GitHub's merge box states "At least 1 approving review is required":
 * "Any one of you or Avery Admin can decide."; "Ada Approver can decide."; "Each of Sam Lee and Ada
 * Approver must decide."; "2 of Ada Approver, Sam Lee, and Lee Park must decide. Rowan Reviewer has
 * decided."; one decision short, "Any one of Sam Lee or Lee Park can decide. Kim Chen has decided." Past five people, the first four and "N others". `eligible` is who may decide, the
 * barred left out. Null once it needs no decision or no one may decide it.
 */
export function whoDecides(
  a: RequirementAnalysis,
  eligible: readonly string[],
  state: CaseState,
  reader?: string,
  /** The person the reader may decide for, when they may act only under a delegation (2). */
  onBehalfOf?: string,
): string | null {
  // A task only an operation completes is decided by no one (wave 7, outside-blockers S3).
  if (a.spec.completedBy) return null;
  const { needed, pending } = remaining(a);
  if (pending === 0) return null;
  const first = (ids: string[]) =>
    [...ids].sort((x, y) => Number(y === reader) - Number(x === reader));
  // Who holds no place yet: a delegate who decided for someone holds one, as the engine refuses.
  const open = first(eligible.filter((id) => !a.decisions.placed.has(id)));
  // Fewer left than decisions needed: no rule can be met, and the explanation says why.
  if (open.length === 0 || open.length < pending) return null;
  const name = (id: string) => actorName(state.names.actors, id, reader);
  const names = foldNames(open.map(name));
  // Where the step asks a Role, and no reassignment, escalation, or fallback asks anyone else, the
  // rule names it first, so the Role reads as everyone's in the list and no one else's, a delegate
  // deciding for one of them included (CP-3): "With the Approver role, any one of …".
  const role = poolRole(a);
  const rule = ruleOf(pending, open.length, names);
  const ruled = role ? `With the ${role} role, ${lowerFirst(rule)}` : rule;
  const decided = first([...a.decisions.deciders]).map(name);
  const has = decided.length === 1 && decided[0] !== "you" ? "has" : "have";
  const done =
    needed > 1 && decided.length ? ` ${capitalize(joinNames(decided))} ${has} decided.` : "";
  // A delegate who may decide only for someone is told so, since the rule names the delegator (S3).
  const forWhom =
    onBehalfOf && reader && !open.includes(reader)
      ? ` You can decide for ${name(onBehalfOf)}.`
      : "";
  return `${ruled}${done}${forWhom}`;
}

/**
 * "Waiting on Sam Lee or Ada Approver."; to Ada Approver as the reader, "Waiting on you or Sam
 * Lee."; where both must decide, "Waiting on Sam Lee and Ada Approver."; where two of three must,
 * "Waiting on 2 of Sam Lee, Ada Approver, and Lee Park."; asking a Party with no one invited, "No
 * one at Ferncliff Housing Alliance is invited.",
 * after "Waiting on Rowan Reviewer." once its escalation asks them (2).
 */
function whoSentence(a: RequirementAnalysis, state: CaseState, reader?: string): string {
  const who = whoIsAsked(a, state, reader);
  const party = uninvitedPartyOf(a, state);
  const none = party ? noOneInvitedSentence(party.name) : undefined;
  if (who) return none ? `Waiting on ${who}. ${none}` : `Waiting on ${who}.`;
  return none ?? noOneAble("this");
}

/** Why a fallback approver may act: no one else may decide it (separation of duties). */
export const FALLBACK_WHY =
  "You are asked because separation of duties leaves no one else to decide this.";

/**
 * Why the reader may act on a Requirement they are asked to act on or may decide (docs/product-
 * principles.md, 8): "You assigned yourself this step.", "This step was reassigned to you.",
 * "This requirement was escalated to you on 3 May 2026.", "You are asked because separation of
 * duties leaves no one else to decide this.", "You are named on this step.", or
 * "You hold the Approver role in Purchasing."; to a delegate who may act only for `onBehalfOf` (2),
 * "Sam Lee delegated reviews to you until 9 May 2026."; null for anyone else.
 */
export function whyYouMayAct(
  a: RequirementAnalysis,
  state: CaseState,
  reader: string | undefined,
  mayAct: boolean,
  now: Date,
  onBehalfOf?: string,
): string | null {
  if (!reader || !mayAct) return null;
  const d = delegatorsOf(state, reader, a.spec.kind, now).find((x) => x.from === onBehalfOf);
  if (d) return delegationSentence({ ...d, kinds: [a.spec.kind] }, state.names.actors, now, reader);
  if (a.reassignment?.actorIds?.includes(reader)) {
    return a.reassignment.byClaim
      ? "You assigned yourself this step."
      : "This step was reassigned to you.";
  }
  if (a.escalated?.actorIds.includes(reader))
    return `This step was escalated to you on ${formatDate(a.escalated.at, state.calendar?.timeZone)}.`;
  if (a.fallback?.actorIds.includes(reader)) return FALLBACK_WHY;
  const policy = a.spec.assignment;
  const party = partyOf(a, state)?.name;
  if (party) return `You were invited to act for ${party}.`;
  if ("members" in policy) return "You are named on this step.";
  if ("role" in policy) {
    return state.names.project
      ? `You hold the ${policy.role} role in ${state.names.project}.`
      : `You hold the ${policy.role} role.`;
  }
  return "You were asked to act on this step.";
}

/** "Needed for Return and Reject.", naming the Outcomes that need a reason; else "Optional." */
export function reasonHelp(outcomes: readonly { name: string; effect: OutcomeEffect }[]): string {
  const needed = outcomes.filter((o) => needsRationale(o.effect)).map((o) => o.name);
  return needed.length ? `Needed for ${joinNames(needed)}.` : "Optional.";
}

/**
 * Who the Case waits on and for what, as one sentence addressed to the reader, with the
 * Requirements waiting on them: "Waiting on you for Approval and on Rowan Reviewer for Legal
 * review."; "No one is currently able to act on Budget review." Null once the Case has
 * ended, whose end is its own sentence.
 */
export function headline(
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): { headline: string | null; waitingOnYou: string[] } {
  const pending = analysis.order
    .map((id) => analysis.requirements.get(id) as RequirementAnalysis)
    .filter((a) => isActive(a) && isPending(a.status));
  const waitingOnYou = reader
    ? pending.filter((a) => waitingOn(a).includes(reader)).map((a) => a.id)
    : [];
  const groups = new Map<string, string[]>();
  const nobody: string[] = [];
  const uninvited = new Set<string>();
  // The reader's own turn leads; a task to set a code is said by the ask that waits for it.
  const mine = (a: RequirementAnalysis) => Number(waitingOnYou.includes(a.id));
  const held = new Set(pending.flatMap((a) => heldFor(a, state, waitingOn(a))));
  const said = (a: RequirementAnalysis) => held.has(a.spec.completedBy?.setAccessCode ?? "");
  for (const a of [...pending].sort((x, y) => mine(y) - mine(x)).filter((x) => !said(x))) {
    const who = whoIsAsked(a, state, reader);
    const party = who ? undefined : partyOf(a, state)?.name;
    if (who) groups.set(who, [...(groups.get(who) ?? []), a.spec.name]);
    else if (party) uninvited.add(party);
    else nobody.push(a.spec.name);
  }
  const ordered = [...groups];
  // With no one to wait on, each Party with no one invited is said, and then what no one can act on.
  const noOneAbleSentences = [
    ...[...uninvited].map(noOneInvitedSentence),
    ...(nobody.length ? [noOneAble(joinNames(nobody))] : []),
  ];
  const text = ordered.length
    ? `Waiting on ${joinNames(ordered.map(([who, names], i) => `${i ? "on " : ""}${who} for ${joinNames(names)}`))}.`
    : noOneAbleSentences.join(" ") || null;
  return { headline: text, waitingOnYou };
}

/**
 * Whom a submission sent the case to, for its toast (wave 7): "Sent to Rowan Reviewer for Budget
 * review." Each pending Requirement it waits on someone other than the reader for, by whom, in the
 * case's order; null when it waits on no one else.
 */
export function sentTo(analysis: CaseAnalysis, state: CaseState, reader: string): string | null {
  const groups = new Map<string, string[]>();
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    if (!isActive(a) || !isPending(a.status) || waitingOn(a).includes(reader)) continue;
    const who = whoIsAsked(a, state, reader);
    if (who) groups.set(who, [...(groups.get(who) ?? []), a.spec.name]);
  }
  const sent = [...groups].map(
    ([who, names], i) => `${i ? "to " : ""}${who} for ${joinNames(names)}`,
  );
  return sent.length ? `Sent to ${joinNames(sent)}.` : null;
}

/** Each Return that reopened it since its last reset, with the Decision whose reason it quotes. */
function returnSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): ExplanationParts["returns"] {
  if (a.status !== "open" && a.status !== "blocked") return [];
  return state.changes.flatMap((c) => {
    if (c.kind !== "returned" || c.requirementId !== a.id || c.sequence < a.decisions.lastReset)
      return [];
    const decision = state.decisions.find((d) => d.id === c.decisionId);
    if (!decision) return [];
    return [
      {
        decisionId: decision.id,
        sentence: `${capitalize(actorName(state.names.actors, decision.deciderId, reader))} returned it from ${requirementName(analysis, c.byRequirementId)}${onDay(c.at, decision.rationale, state.calendar?.timeZone)}`,
      },
    ];
  });
}

function reconfirmationSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string[] {
  const parts: string[] = [];
  for (const [id, triggers] of a.decisions.affected) {
    const d = a.decisions.counted.find((x) => x.id === id) as Decision;
    parts.push(...triggers.map((t) => triggerSentence(t, d, a, analysis, state, reader)));
  }
  if (parts.length) parts.push(`${a.spec.name} needs to be reconfirmed, or decided again.`);
  return parts;
}

/** Who vetoed, calling `reader` "you". */
const vetoer = (veto: Decision, state: CaseState, reader?: string): string =>
  actorName(state.names.actors, veto.deciderId, reader);

/** Why a blocked Requirement waits: what it depends on, then each Return it awaits the resubmission of. */
function blockedSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string[] {
  const name = a.spec.name;
  const waits = dependencyNames(analysis, a);
  return [
    ...(waits.length ? [`${name} waits for ${joinNames(waits)}.`] : []),
    ...a.pendingReturns.map((r) => {
      const decision = state.decisions.find((d) => d.id === r.decisionId);
      const who = decision
        ? capitalize(actorName(state.names.actors, decision.deciderId, reader))
        : name;
      return `${who} returned ${requirementName(analysis, r.requirementId)} on ${formatDate(r.at, state.calendar?.timeZone)}, and ${name} waits for it to be resubmitted.`;
    }),
  ];
}

/** Whom an open or affected Requirement waits on, and how many of its decisions remain. */
const waitingSentences = (a: RequirementAnalysis, state: CaseState, reader?: string): string[] => [
  whoSentence(a, state, reader),
  ...(a.decisions.needed > 1 ? [`${remaining(a).sentence}.`] : []),
];

/**
 * The sentences of a Requirement's status alone, before its Returns and stale evidence; the
 * Evidence still missing is `explanationParts`' own part.
 */
function statusSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string[] {
  const name = a.spec.name;
  const actors = state.names.actors;
  const { veto } = a.decisions;
  switch (a.status) {
    case "not_applicable":
      return [`${name} does not apply to this case.`];
    case "withdrawn":
      if (a.condition) return [`${name} ${conditionWords(a, analysis, state).withdrawn}.`];
      return [a.removedBy ? `${name} was removed.` : `${name} no longer applies.`];
    case "ended":
      return [`${name} ended with the case.`];
    case "vetoed":
      return veto
        ? [
            `Vetoed by ${vetoer(veto, state, reader)}${onDay(veto.at, veto.rationale, state.calendar?.timeZone)}`,
          ]
        : [];
    case "waived":
      return a.waiver
        ? [
            `Waived by ${actorName(actors, a.waiver.by, reader)}${onDay(a.waiver.at, a.waiver.reason, state.calendar?.timeZone)}`,
          ]
        : [];
    case "satisfied":
      return [
        ...satisfyingDecisions(a.decisions).map((d) =>
          decisionSentence(actors, d, reader, state.calendar?.timeZone),
        ),
        ...reconfirmationSentences(a, analysis, state, reader),
      ];
    case "needs_reconfirmation":
      return [
        ...reconfirmationSentences(a, analysis, state, reader),
        ...waitingSentences(a, state, reader),
      ];
    case "blocked":
      return [
        ...blockedSentences(a, analysis, state, reader),
        ...reconfirmationSentences(a, analysis, state, reader),
      ];
    case "open":
      return waitingSentences(a, state, reader);
  }
}

/**
 * A Requirement's explanation in the parts `statusExplanation` joins, so a page that shows a part
 * on its own leaves it out by part, not by searching the joined text (quality service J-5): its
 * status, the Evidence still missing while it is to be worked, each Return that reopened it with
 * the Decision whose reason that sentence quotes, and the Evidence gone stale.
 */
export interface ExplanationParts {
  status: string[];
  missing: string[];
  returns: { decisionId: string; sentence: string }[];
  stale: string[];
}

/** The parts of one Requirement's explanation, calling `reader`, when given, "you". */
function explanationParts(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): ExplanationParts {
  return {
    status: statusSentences(a, analysis, state, reader),
    // An open Requirement is the one status that says what Evidence it still needs.
    missing: a.status === "open" ? a.evidence.missing : [],
    returns: returnSentences(a, analysis, state, reader),
    stale: a.evidence.stale,
  };
}

/** The explanation the parts make, in their order; `missing: false` leaves that part out. */
export const joinExplanation = (p: ExplanationParts, { missing = true } = {}): string =>
  [
    ...p.status,
    ...(missing ? p.missing : []),
    ...p.returns.map((r) => r.sentence),
    ...p.stale,
  ].join(" ");

/** The explanation of one Requirement's status, calling `reader`, when given, "you". */
export const statusExplanation = (
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string => joinExplanation(explanationParts(a, analysis, state, reader));

/**
 * The deadline of a Requirement still to be worked, as its own sentence: "It is due on 3 May
 * 2026.", one in business days naming the day it ends on; once passed, "It was due today." or "It was due 2 days ago." One counted from a fact
 * names its day and the fact with its day, "It is due on 30 September 2026, 6 months after Audit
 * accepted (31 March 2026).", or
 * says it waits for the fact: "It has no deadline until Audit accepted is set." Null otherwise.
 */
export function dueSentenceOf(a: RequirementAnalysis, state: CaseState, now: Date): string | null {
  if (!isWorkable(a.status)) return null;
  return a.paused ? pausedSentence(a.paused) : runningDueSentence(a, state, now);
}

/** "It has no deadline until Audit accepted is set.": a deadline counted from a fact not yet set. */
export const noDeadlineUntil = (fact: string): string => `It has no deadline until ${fact} is set.`;

/** The deadline of a Requirement still to be worked whose deadline runs, as `dueSentenceOf` says it. */
function runningDueSentence(a: RequirementAnalysis, state: CaseState, now: Date): string | null {
  const from = a.spec.deadlineFrom;
  if (!a.dueAt)
    return from && state.openedAt[a.id]
      ? noDeadlineUntil(nameOrId(state.names.attributes, from.fact))
      : null;
  const passed = a.dueAt.getTime() < now.getTime();
  if (a.dueOn) {
    // An outside reader sees the fact's own day beside its name, not a count to work out.
    const factDay = from && parseDay(state.facts[from.fact]);
    const words = deadlineWords(
      a.spec,
      state.names.attributes,
      true,
      factDay ? formatDate(factDay) : undefined,
    );
    const day = formatDate(parseDay(a.dueOn) as Date);
    return `It ${passed ? "was" : "is"} due on ${words ? `${day}, ${words}` : day}.`;
  }
  // An instant deadline names its day where the case counts its days, as the row's column does.
  if (!passed) return `It is due on ${formatDate(a.dueAt, state.calendar?.timeZone)}.`;
  const days = daysSince(a.dueAt, now, state.calendar?.timeZone);
  return days === 0 ? "It was due today." : `It was due ${count(days, "day")} ago.`;
}

/**
 * A deadline paused while a Return waits (owner decision 2026-10-21): "Its deadline is paused until
 * Quote is resubmitted.", or for a Return to a review, "until Final review is
 * decided again."
 */
export function pausedSentence(p: Pick<Pause, "waitingFor">): string {
  return `Its deadline is paused until ${backClauses(p, "is")}.`;
}

/**
 * What a Return named and how each comes back, by its own kind: "Quote is
 * resubmitted", "Quote is resubmitted and Legal review is decided again"; with
 * "to be", "Quote to be resubmitted".
 */
function backClauses(p: Pick<Pause, "waitingFor">, verb: "is" | "to be"): string {
  const groups = [
    {
      names: p.waitingFor.filter((w) => w.kind === "submission").map((w) => w.name),
      how: "resubmitted",
    },
    {
      names: p.waitingFor.filter((w) => w.kind !== "submission").map((w) => w.name),
      how: "decided again",
    },
  ];
  return groups
    .filter((g) => g.names.length > 0)
    .map((g) => {
      const be = verb === "to be" ? "to be" : g.names.length === 1 ? "is" : "are";
      return `${joinNames(g.names)} ${be} ${g.how}`;
    })
    .join(" and ");
}

/** What a paused Requirement waits for, as a row says it: "Waiting for Quote to be resubmitted." */
export const pausedWaiting = (p: Pick<Pause, "waitingFor">): string =>
  `Waiting for ${backClauses(p, "to be")}.`;

/**
 * A deadline as a list row prints it after a requirement's name: "Due 3 May 2026". One that is a
 * day, from a fact or in business days, falls due at the midnight that ends it in the calendar's
 * zone, and names that day.
 */
export const dueText = (dueAt: Date, endsDay = false, timeZone = "UTC"): string =>
  `Due ${formatDate(endsDay ? localDay(lastDay(dueAt), timeZone) : dueAt)}`;

/**
 * The same deadline as a phone's row has room for: "3 May", with its year only when it falls in
 * another year than `now`, as Linear's rows write a date.
 */
export const dueShort = (dueAt: Date, endsDay = false, timeZone = "UTC", now = dueAt): string => {
  const day = endsDay ? localDay(lastDay(dueAt), timeZone) : dueAt;
  const [d, month, year] = formatDate(day).split(" ") as [string, string, string];
  const thisYear = String(localDay(now, timeZone).getUTCFullYear());
  return `${d} ${month.slice(0, 3)}${year === thisYear ? "" : ` ${year}`}`;
};

/**
 * What a Requirement asks of the reader, by its kind and state and the actions open to them:
 * "Decide on Approval.", "Add the quote to Quote.", "Submit Quote and
 * justification.", "Acknowledge Delivery.", "Reconfirm your decision on Budget review."; one that
 * waits says for what, "Approval waits for Budget review."; null when nothing is open to them.
 */
export function askSentence(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  actions: readonly Action[],
  reader?: string,
): string | null {
  const name = a.spec.name;
  if (a.status === "blocked") return `${name} waits for ${joinNames(waitsFor(analysis, a))}.`;
  const open = actions.filter((x) => x.requirementId === a.id);
  const reconfirms = open.flatMap((x) => (x.command === "reconfirm" ? [x.decisionId] : []));
  if (reconfirms.length) {
    const own = state.decisions.some((d) => reconfirms.includes(d.id) && d.deciderId === reader);
    return `Reconfirm ${own ? "your" : "the"} decision on ${name}.`;
  }
  if (!open.some((x) => x.command === "decide")) return null;
  switch (a.spec.kind) {
    case "submission":
      if (a.evidence.short.length) return `Add ${joinNames(a.evidence.short)} to ${name}.`;
      return `${a.condition ? "Meet the condition" : "Submit"} ${name}.`;
    case "acknowledgement":
      return a.condition
        ? `Verify the condition ${requirementName(analysis, provideOf(a.condition.id))}.`
        : `Acknowledge ${name}.`;
    default:
      return `Decide on ${name}.`;
  }
}

/** The explanation followed by its deadline, for a surface that prints the two as one paragraph. */
export const explanationWithDue = (
  r: Pick<RequirementEvaluation, "explanation" | "dueSentence">,
): string => [r.explanation, r.dueSentence].filter(Boolean).join(" ");

export function barredSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): { actorId: string; reason: string }[] {
  return [...a.barred]
    .sort(([x], [y]) => byCodeUnit(x, y))
    .map(([actorId]) => ({
      actorId,
      reason: barredRefusal(
        analysis,
        a,
        actorId,
        capitalize(actorName(state.names.actors, actorId, reader)),
        actorId === reader ? "you" : "they",
      ).message,
    }));
}

/**
 * Where a Requirement stands, after its name: "is waiting on you", "waits for Budget review", "was
 * vetoed by Rowan Reviewer"; null when it is open and no one is able to act on it.
 */
function standing(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string | null {
  if (a.status === "blocked") return `waits for ${joinNames(waitsFor(analysis, a))}`;
  if (a.status === "vetoed" && a.decisions.veto)
    return `was vetoed by ${vetoer(a.decisions.veto, state, reader)}`;
  if (a.status !== "open") return statusPhrase[a.status];
  const who = whoIsAsked(a, state, reader);
  if (who) return `is waiting on ${who}`;
  const party = partyOf(a, state)?.name;
  return party ? `waits on no one, since no one at ${party} is invited` : null;
}

/** A Condition stands as its owner's Requirement while the verifier's waits for it (2). */
function standsAs(a: RequirementAnalysis, analysis: CaseAnalysis): RequirementAnalysis {
  const provide = a.condition && a.status === "blocked" && provideOf(a.condition.id);
  return provide ? (analysis.requirements.get(provide) as RequirementAnalysis) : a;
}

/**
 * "The Approved milestone has been reached."; "The Approved milestone waits for Approval and Legal
 * review."; waiting for one, it says that one's state as the blockers do: "The Approved milestone
 * waits for Approval, which is waiting on you."; "..., which Rowan Reviewer vetoed." `listed`
 * names the one without its state, for the blockers once they have said it.
 */
export function milestoneExplanation(
  id: string,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
  listed = false,
): string {
  const m = analysis.milestones.get(id) as { reached: boolean; blockedBy: string[] };
  const subject = capitalize(theMilestone(milestoneName(analysis, id)));
  if (m.reached) return `${subject} has been reached.`;
  const only =
    m.blockedBy.length === 1 && !listed && analysis.requirements.get(m.blockedBy[0] as string);
  if (!only)
    return `${subject} waits for ${joinNames(m.blockedBy.map((r) => waitedName(analysis, r)))}.`;
  const s = standsAs(only, analysis);
  const veto = s.status === "vetoed" && s.decisions.veto;
  const which = veto
    ? `${vetoer(veto, state, reader)} vetoed`
    : (standing(s, analysis, state, reader) ?? NO_ONE_ABLE);
  return `${subject} waits for ${waitedName(analysis, only.id)}, which ${which}.`;
}

/**
 * A Requirement a sentence is about, by name; either part of a Condition is the Condition, named by
 * the decider's words without the stop they may end on, so no sentence runs into another: "The
 * condition Send the agreement is waiting on you.", never "Send the agreement. is waiting on you."
 * (2; clarity critique, requester).
 */
function waitedName(analysis: CaseAnalysis, id: string): string {
  const c = analysis.requirements.get(id)?.condition;
  if (!c) return requirementName(analysis, id);
  const words = requirementName(analysis, provideOf(c.id)).replace(/[.!?]+$/, "");
  return `the condition ${words}`;
}

/** A Stage with its status and the Requirements open in it. */
type StageStanding = Stage & Pick<StageEvaluation, "status" | "open">;

export function stageExplanation(stage: StageStanding, analysis: CaseAnalysis): string {
  const { status, open, entersWhen } = stage;
  const name = theStage(stage.name);
  if (status === "complete") return `${capitalize(name)} is complete.`;
  if (analysis.ended) return `The case ended before ${name} was complete.`;
  // Only a Stage that waits for a Milestone is not entered while the case runs.
  if (status === "not_entered")
    return `${capitalize(name)} begins at ${theMilestone(milestoneName(analysis, entersWhen as string))}.`;
  const names = open.map((r) => requirementName(analysis, r));
  return `${capitalize(name)} is active${names.length ? ` with ${joinNames(names)} open` : ""}.`;
}

/**
 * Each Condition on the Case (2; docs/case-model.md, Evaluation), in the order set: whom it asks,
 * what it blocks, where it stands, and its sentence, who set it and then "It was met on 5 May
 * 2026.", "It ended with the case.", why it is withdrawn, or what it blocks.
 */
export function conditionEvaluations(
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): ConditionEvaluation[] {
  return analysis.order.flatMap((id) => {
    const provide = analysis.requirements.get(id) as RequirementAnalysis;
    const link = provide.condition;
    if (!link || id !== provideOf(link.id)) return [];
    const verify = analysis.requirements.get(verifyOf(link.id)) as RequirementAnalysis;
    const w = conditionWords(provide, analysis, state, reader);
    const metAt = satisfyingDecisions(verify.decisions).at(-1)?.at ?? verify.waiver?.at;
    const [status, where] = !provide.applies
      ? (["withdrawn", `It ${w.withdrawn}.`] as const)
      : isMet(verify)
        ? ([
            "met",
            `It was met on ${formatDate(metAt as Date, state.calendar?.timeZone)}.`,
          ] as const)
        : analysis.ended
          ? (["ended", "It ended with the case."] as const)
          : (["open", w.blocks] as const);
    return [
      {
        id: link.id,
        text: provide.spec.name,
        requirementId: link.decision.requirementId,
        owner: whoIsAsked(provide, state, reader),
        verifier: whoIsAsked(verify, state, reader),
        blocks: link.blocks,
        status,
        sentence: `${w.set} ${where}`,
      },
    ];
  });
}

/** A sentence of what blocks completion, and whether the headline already says it. */
interface BlockerLine {
  sentence: string;
  inHeadline: boolean;
}

/**
 * The pending Requirements the headline names: each one it says whom it waits on for, or, when it
 * waits on no one, each it says no one can act on.
 */
function headlineNames(analysis: CaseAnalysis, state: CaseState, reader?: string): Set<string> {
  const pending = [...analysis.requirements.values()].filter(
    (a) => isActive(a) && isPending(a.status),
  );
  const asked = pending.filter((a) => whoIsAsked(a, state, reader) !== null);
  return new Set((asked.length ? asked : pending).map((a) => a.id));
}

/**
 * What blocks completion, one line per fact, the root cause first (docs/product-principles.md, 8):
 * what each Requirement waits on or for, what it waits for before it, then each final Milestone
 * after what it waits for. A Milestone that waits for one Requirement says its state in the same
 * sentence: "The Approved milestone waits for Approval, which is waiting on you."
 */
function blockerLines(
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  reader?: string,
): BlockerLine[] {
  const named = headlineNames(analysis, state, reader);
  const out: BlockerLine[] = [];
  const seen = new Set<string>();
  /** What a blocked Requirement's own blockers wait on, each once. */
  const dependencies = (a: RequirementAnalysis) => {
    if (a.status !== "blocked") return;
    for (const r of a.blockedByRequirements) explain(r);
    for (const m of a.blockedByMilestones)
      for (const r of analysis.milestones.get(m)?.blockedBy ?? []) explain(r);
    for (const r of a.pendingReturns) explain(r.requirementId);
  };
  /** What it waits on in turn, then its sentence unless `said` gave it already; each once. */
  const explain = (id: string, said = false) => {
    const a = analysis.requirements.get(id);
    if (!a || seen.has(id)) return;
    const s = standsAs(a, analysis);
    seen.add(id).add(s.id);
    dependencies(s);
    if (said) return;
    const phrase = standing(s, analysis, state, reader);
    const name = waitedName(analysis, id);
    out.push({
      sentence: phrase ? `${capitalize(name)} ${phrase}.` : noOneAble(name),
      inHeadline: named.has(s.id),
    });
  };
  for (const m of analysis.normalized.milestones.values()) {
    const blockedBy = analysis.milestones.get(m.id)?.blockedBy ?? [];
    if (!m.final || blockedBy.length === 0) continue;
    // A Milestone waiting for one Requirement says its state, unless the blockers said it already.
    const one = blockedBy.length === 1 && !seen.has(blockedBy[0] as string);
    const sentence = milestoneExplanation(m.id, analysis, state, reader, !one);
    for (const r of blockedBy) explain(r, one);
    const all = blockedBy.every((r) => {
      const a = analysis.requirements.get(r);
      return a !== undefined && named.has(standsAs(a, analysis).id);
    });
    out.push({ sentence, inHeadline: all });
  }
  for (const a of analysis.requirements.values()) {
    if (!isWorkable(a.status)) continue;
    for (const policy of policiesInForce(state, a.spec.cites ?? [], now).missing)
      out.push({
        sentence: refusals.noPolicyVersion(policy, a.spec.name, "decided").message,
        inHeadline: false,
      });
  }
  return out;
}

/**
 * What blocks completion, one sentence per fact, the root cause first (`blockerLines`); once the
 * Case has ended, how it ended.
 */
export function blockers(
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  reader?: string,
): string[] {
  if (analysis.ended)
    return [
      refusals.ended(analysis.ended.state, analysis.ended.at, state.calendar?.timeZone).message,
    ];
  return blockerLines(analysis, state, now, reader).map((l) => l.sentence);
}

/**
 * What "Where it stands" says under the headline: the blockers less what the headline says (a
 * Requirement it names, and a Milestone waiting only for those), the root cause first, as GitHub
 * states a pull request's standing once and lists only the conditions beneath it.
 */
export const whereItStands = (
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  reader?: string,
): string[] =>
  blockerLines(analysis, state, now, reader)
    .filter((l) => !l.inHeadline)
    .map((l) => l.sentence);

/**
 * Each Requirement's explanation in its parts, by id, as `evaluate` joins them for `reader`, for a
 * page that shows a part on its own (quality service J-5). Kept off the evaluation, which every API
 * output carries.
 */
export function explanationsOf(
  state: CaseState,
  now: Date,
  reader?: string,
): Map<string, ExplanationParts> {
  const analysis = analyze(state, now);
  return new Map(
    [...analysis.requirements].map(([id, a]) => [id, explanationParts(a, analysis, state, reader)]),
  );
}
