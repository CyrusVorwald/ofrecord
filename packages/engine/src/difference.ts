/** What a command changes, structured and in sentences (docs/case-model.md, Commands). */
import type { Difference, Evaluation } from "@ofrecord/schemas";
import { provideOf, verifyOf } from "./evaluate/conditions.ts";
import { noOneAble } from "./evaluate/explain.ts";
import { milestoneDelta, reachedMilestones } from "./milestones.ts";
import { isGone, isPending, isReopenable, isWorkable } from "./status.ts";
import { canonical, capitalize, humanizeKey, joinNames, theMilestones } from "./text.ts";

/** What changed between two evaluations, by id, with the names the sentences use. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function changesOf(before: Evaluation, after: Evaluation) {
  const prior = new Map(before.requirements.map((r) => [r.id, r]));
  const names = new Map(after.requirements.map((r) => [r.id, r.name]));
  const introduced: string[] = [];
  const withdrawn: string[] = [];
  const reopened: string[] = [];
  const needsReconfirmation: string[] = [];
  const remainsValid: string[] = [];
  const unasked: string[] = [];
  const opened: string[] = [];
  for (const r of after.requirements) {
    const p = prior.get(r.id);
    const wasPresent = p !== undefined && !isGone(p.status);
    const isPresent = !isGone(r.status);
    const affected = r.needsReconfirmation.length > 0;
    const wasAffected = (p?.needsReconfirmation.length ?? 0) > 0;
    if (!wasPresent && isPresent && isWorkable(r.status)) {
      introduced.push(r.id);
      if (r.eligible.length === 0) unasked.push(r.id);
    } else if (wasPresent && !isPresent) withdrawn.push(r.id);
    else if (p && isReopenable(p.status) && isWorkable(r.status) && !affected) {
      reopened.push(r.id);
    } else if (p?.status === "blocked" && isPending(r.status)) opened.push(r.id);
    if (affected && !wasAffected) needsReconfirmation.push(r.id);
    if (p?.status === "satisfied" && r.status === "satisfied") remainsValid.push(r.id);
  }
  for (const p of before.requirements) {
    if (!names.has(p.id) && !isGone(p.status)) {
      withdrawn.push(p.id);
      names.set(p.id, p.name);
    }
  }
  const { reached, lost } = milestoneDelta(reachedMilestones(before), reachedMilestones(after));
  const milestoneNames = new Map(
    [...before.milestones, ...after.milestones].map((m) => [m.id, m.name]),
  );
  // "Remains valid" is worth saying only when some Decision was at stake.
  const atStake = needsReconfirmation.length > 0;
  return {
    introduced,
    withdrawn,
    reopened,
    needsReconfirmation,
    remainsValid: atStake ? remainsValid : [],
    milestonesReached: reached,
    milestonesLost: lost,
    unasked,
    opened,
    ended: after.ended && !before.ended ? after.ended.state : undefined,
    caseReopened: before.ended !== undefined && !after.ended,
    name: (id: string) => names.get(id) ?? humanizeKey(id),
    milestones: (ids: string[]) =>
      theMilestones(ids.map((id) => milestoneNames.get(id) ?? humanizeKey(id))),
  };
}
type Changes = ReturnType<typeof changesOf>;

/**
 * "introduces Legal review", "requires Budget review to reconfirm", leaving out `named`; with
 * `opened`, those a dependency held back, which only a confirmation names.
 */
function changeClauses(c: Changes, named: readonly string[] = [], opened: string[] = []) {
  const list = (ids: string[]) => joinNames(ids.filter((id) => !named.includes(id)).map(c.name));
  return [
    ["opens", list(opened)],
    ["introduces", list(c.introduced)],
    ["withdraws", list(c.withdrawn)],
    ["reopens", list(c.reopened)],
    ["requires", list(c.needsReconfirmation), " to reconfirm"],
  ]
    .filter(([, names]) => names)
    .map(([verb, names, rest = ""]) => `${verb} ${names}${rest}`);
}

const reachedClause = (c: Changes): string[] =>
  c.milestonesReached.length ? [`reaches ${c.milestones(c.milestonesReached)}`] : [];

/** "Budget review remains valid.", when a Decision was at stake. */
const remainsSentence = (c: Changes): string[] =>
  c.remainsValid.length
    ? [
        `${joinNames(c.remainsValid.map(c.name))} ${c.remainsValid.length === 1 ? "remains" : "remain"} valid.`,
      ]
    : [];

/**
 * Who cannot act on a Requirement introduced asking no one: "No one is currently able to act on
 * Insurance check.", or for a Party with no one invited, "No one at Ferncliff Housing Alliance is invited."
 */
function unaskedSentences(c: Changes, after: Evaluation): string[] {
  const party = (id: string) => after.requirements.find((r) => r.id === id)?.noOneInvited?.sentence;
  const nobody = c.unasked.filter((id) => !party(id)).map(c.name);
  return [
    ...new Set(c.unasked.flatMap((id) => party(id) ?? [])),
    ...(nobody.length ? [noOneAble(joinNames(nobody))] : []),
  ];
}

/** "the Approved milestone would no longer be reached" */
const lostPhrase = (c: Changes): string =>
  c.milestonesLost.length ? `${c.milestones(c.milestonesLost)} would no longer be reached` : "";

const lostSentence = (c: Changes): string[] =>
  lostPhrase(c) ? [`${capitalize(lostPhrase(c))}.`] : [];

/**
 * What changed between two evaluations; "Nothing about this case changes." when the two are the
 * same, as for a migration to identical content. `notes` follow, as a migration's Checks do.
 */
export function difference(
  before: Evaluation,
  after: Evaluation,
  notes: string[] = [],
): Difference {
  const c = changesOf(before, after);
  const clauses = [...(c.caseReopened ? ["reopens the case"] : []), ...changeClauses(c)];
  const milestoneClauses = [
    ...reachedClause(c),
    ...(c.ended ? [`ends the case as ${c.ended}`] : []),
  ];
  const sentences = [
    ...(clauses.length ? [`This ${joinNames(clauses)}.`] : []),
    ...remainsSentence(c),
    ...(milestoneClauses.length ? [`This ${joinNames(milestoneClauses)}.`] : []),
    ...lostSentence(c),
  ];
  return {
    introduced: c.introduced,
    withdrawn: c.withdrawn,
    reopened: c.reopened,
    needsReconfirmation: c.needsReconfirmation,
    remainsValid: c.remainsValid,
    milestonesReached: c.milestonesReached,
    milestonesLost: c.milestonesLost,
    ...(c.ended ? { ended: c.ended } : {}),
    sentences: [
      ...(canonical(before) === canonical(after)
        ? ["Nothing about this case changes."]
        : sentences),
      ...notes,
    ],
    unattended: unaskedSentences(c, after),
  };
}

/** What a command acts on, for the confirmation that says what it does. */
interface CommandAct {
  /** "Case 35", named when the command ends it. */
  caseName: string;
  /** The Requirement the command names, which its own words already say. */
  requirementId?: string;
  /** The Outcome a decision chooses, which leads what follows. */
  outcome?: string;
}

/**
 * What a decision does to its own Requirement, and the Requirements that says it sent back; with
 * no Outcome, what lifting its veto does: "returns Legal review to open", or satisfies it.
 */
function decisionLead(
  before: Evaluation,
  after: Evaluation,
  requirementId: string,
  outcome?: string,
): { lead: string; named: string[] } | undefined {
  const r = after.requirements.find((x) => x.id === requirementId);
  const effect = r?.outcomes.find((o) => o.name === outcome)?.effect;
  const lifted = before.requirements.find((x) => x.id === requirementId)?.status === "vetoed";
  if (!r || !(effect || lifted)) return undefined;
  if (effect === "returns") {
    const earlier = before.requirements.find((x) => x.id === requirementId)?.blockedBy ?? [];
    const sent = r.blockedBy.filter(
      (id) => !earlier.includes(id) && after.requirements.some((x) => x.id === id),
    );
    const name = (id: string) =>
      after.requirements.find((x) => x.id === id)?.name ?? humanizeKey(id);
    return sent.length
      ? { lead: `sends ${joinNames(sent.map(name))} back for resubmission`, named: sent }
      : { lead: `keeps ${r.name} open`, named: [] };
  }
  if (r.status === "vetoed")
    return {
      lead: `blocks ${r.name} until the veto is overridden or the requirement reopened`,
      named: [],
    };
  if (r.status === "satisfied") return { lead: `satisfies ${r.name}`, named: [] };
  if (!isWorkable(r.status)) return undefined;
  return { lead: effect ? `counts toward ${r.name}` : `returns ${r.name} to open`, named: [] };
}

/**
 * The Conditions a decision on `requirementId` set (2), "sets the condition Provide the insurance
 * certificate", and their Requirements, which that already names; the headline says who is asked.
 */
function conditionsSet(before: Evaluation, after: Evaluation, requirementId?: string) {
  const had = new Set((before.conditions ?? []).map((x) => x.id));
  const set = (after.conditions ?? []).filter(
    (x) => x.requirementId === requirementId && !had.has(x.id),
  );
  return {
    asks: set.map((x) => `sets the condition ${x.text}`),
    named: set.flatMap((x) => [provideOf(x.id), verifyOf(x.id)]),
  };
}

/**
 * What a command does, as the rest of a sentence its confirmation opens with the act: "satisfies
 * Approval. Waiting on Rowan Reviewer for Legal review.", "ends Case 35 as approved.", "introduces
 * Legal review.", or "changes nothing else." A decision leads with what it does to its own
 * Requirement and closes with whom the Case then waits on, as `after` addresses its reader.
 */
export function consequence(before: Evaluation, after: Evaluation, act: CommandAct): string {
  const c = changesOf(before, after);
  if (c.ended) return `ends ${act.caseName} as ${c.ended}.`;
  const decided = act.requirementId
    ? decisionLead(before, after, act.requirementId, act.outcome)
    : undefined;
  const set = conditionsSet(before, after, act.requirementId);
  const named = [
    ...(act.requirementId ? [act.requirementId] : []),
    ...(decided?.named ?? []),
    ...set.named,
  ];
  const clauses = [
    ...(c.caseReopened ? ["returns it to active"] : []),
    ...(decided ? [decided.lead] : []),
    ...set.asks,
    ...changeClauses(c, named, c.opened),
    ...reachedClause(c),
  ];
  // With nothing else to say, a lost Milestone leads: "means the Reviewed milestone would ...".
  const lost = lostPhrase(c);
  const lead = clauses.length ? clauses : [lost ? `means ${lost}` : "changes nothing else"];
  const waiting = act.outcome || after.headline !== before.headline ? after.headline : null;
  return [
    `${joinNames(lead)}.`,
    ...remainsSentence(c),
    ...(clauses.length ? lostSentence(c) : []),
    ...(waiting ? [waiting] : []),
  ].join(" ");
}
