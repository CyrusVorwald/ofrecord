import type { DecisionRef, RequirementEvaluation, Stage, StageEvaluation } from "@ofrecord/schemas";
import { refusals } from "../refusals.ts";
import type { CaseState, Decision } from "../state.ts";
import { isActive, isWorkable } from "../status.ts";
import {
  byCodeUnit,
  capitalize,
  count,
  daysBetween,
  describeTests,
  formatDate,
  joinNames,
  renderLiteral,
  stop,
} from "../text.ts";
import { askedOf } from "./actions.ts";
import { factOf, matchesTests } from "./applicability.ts";
import { satisfyingDecisions, type Trigger } from "./decisions.ts";
import { evidenceLabel, needsSentence, the } from "./evidence.ts";
import {
  actorName,
  attributeName,
  dependencyNames,
  milestoneName,
  requirementName,
  waitsFor,
} from "./names.ts";
import { policiesInForce } from "./policies.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/** Plain-language sentences for every state (docs/product-principles.md, 8). */

export const decisionRef = (d: Decision): DecisionRef => ({
  id: d.id,
  actorId: d.actorId,
  deciderId: d.deciderId,
  outcome: d.outcome,
  at: d.at.toISOString(),
});

/**
 * "Sam Lee chose Approve on 1 May 2026."; "Lee Park chose Approve on behalf of Sam Lee on 1 May
 * 2026."; to Sam Lee as the reader, "You chose Approve on 1 May 2026."
 */
export function decisionSentence(
  actors: Record<string, string>,
  d: Pick<Decision, "actorId" | "deciderId" | "outcome" | "at">,
  reader?: string,
): string {
  const by =
    d.deciderId === d.actorId
      ? actorName(actors, d.actorId, reader)
      : `${actorName(actors, d.actorId, reader)} on behalf of ${actorName(actors, d.deciderId, reader)}`;
  return `${capitalize(by)} chose ${d.outcome} on ${formatDate(d.at)}.`;
}

/** Why a Requirement applies, does not apply, was added, or was removed. */
export function whyRequired(
  a: RequirementAnalysis,
  state: CaseState,
  now: Date,
  reader?: string,
): string {
  const name = a.spec.name;
  const { inForce, missing } = policiesInForce(state, a.spec.cites ?? [], now);
  const policyNames = [
    ...inForce.map((p) => p.name),
    ...missing.map((m) => `${m} (no version in force today)`),
  ];
  const under = policyNames.length ? `, under ${joinNames(policyNames)}` : "";
  if (a.removedBy) {
    return `${name} was removed by ${actorName(state.names.actors, a.removedBy.by, reader)} on ${formatDate(a.removedBy.at)}${a.removedBy.reason ? `: ${stop(a.removedBy.reason)}` : "."}`;
  }
  const tests = a.matchedTests;
  if (tests.length === 0) {
    const added =
      a.addedBy && !a.addedBy.byMigration
        ? `${name} was added by ${actorName(state.names.actors, a.addedBy.by, reader)} on ${formatDate(a.addedBy.at)}${a.addedBy.reason ? `: ${stop(a.addedBy.reason)}` : "."}`
        : `${name} applies to every case${under}.`;
    return a.spec.description ? `${added} ${a.spec.description}` : added;
  }
  const rule = joinNames(
    tests.map((t) => describeTests(attributeName(state.names.attributes, t.attribute), t.is)),
  );
  const fact = (t: (typeof tests)[number]) =>
    `${attributeName(state.names.attributes, t.attribute)} is ${renderLiteral(factOf(state.facts, t.attribute))}`;
  if (!a.applies) {
    const failing = tests.filter((t) => !matchesTests(factOf(state.facts, t.attribute), t.is));
    return `${name} does not apply because ${joinNames(failing.map(fact))}. It applies only when ${rule}.`;
  }
  return `${name} applies when ${rule}${under}. ${joinNames(tests.map(fact))}.`;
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
  const after = `after ${actorName(state.names.actors, d.deciderId, reader)} decided ${a.spec.name} on ${formatDate(d.at)}`;
  switch (t.kind) {
    case "evidence": {
      const item = analysis.evidence.byId.get(t.evidenceId);
      const label = item ? evidenceLabel(item, state.names) : { text: "evidence", named: false };
      return `${the(label)} changed ${after}.`;
    }
    case "fact":
      return `${attributeName(state.names.attributes, t.attribute)} changed ${after}.`;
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
    needed > 1 ? `${decided} of ${count(needed, a.spec.kind)}; ${pending} pending` : "";
  return { needed, decided, pending, sentence };
}

/** Who is asked and has not yet decided, excluding anyone a separation-of-duties rule bars. */
export function waitingOn(a: RequirementAnalysis, state: CaseState): string[] {
  return askedOf(a, state).filter((id) => !a.decisions.deciders.has(id) && !a.barred.has(id));
}

/** "Waiting on Sam Lee and Ada Approver."; to Ada Approver as the reader, "Waiting on you and Sam Lee." */
function whoSentence(a: RequirementAnalysis, state: CaseState, reader?: string): string {
  const asked = waitingOn(a, state);
  if (asked.length > 0) {
    const first = asked.filter((id) => id === reader);
    const names = [...first, ...asked.filter((id) => id !== reader)].map((id) =>
      actorName(state.names.actors, id, reader),
    );
    return `Waiting on ${joinNames(names)}.`;
  }
  if ("role" in a.spec.assignment) {
    const role = state.names.roles?.[a.spec.assignment.role] ?? a.spec.assignment.role;
    return `Waiting on anyone with the ${role} role.`;
  }
  return "No one is currently able to decide this.";
}

/** "It is due on 3 May 2026."; once passed, "It was due today." or "It was due 2 days ago." */
export function dueSentence(dueAt: Date, now: Date): string {
  if (dueAt.getTime() < now.getTime()) {
    const days = daysBetween(dueAt, now);
    return days === 0 ? "It was due today." : `It was due ${count(days, "day")} ago.`;
  }
  return `It is due on ${formatDate(dueAt)}.`;
}

function returnSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): string[] {
  if (a.status !== "open" && a.status !== "blocked") return [];
  return state.changes.flatMap((c) => {
    if (c.kind !== "returned" || c.requirementId !== a.id || c.sequence < a.decisions.lastReset) {
      return [];
    }
    const decision = state.decisions.find((d) => d.id === c.decisionId);
    if (!decision) return [];
    return [
      `${capitalize(actorName(state.names.actors, decision.deciderId, reader))} returned it from ${requirementName(analysis, c.byRequirementId)} on ${formatDate(c.at)}${decision.rationale ? `: ${stop(decision.rationale)}` : "."}`,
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

/** The explanation of one Requirement's status, calling `reader`, when given, "you". */
export function statusExplanation(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  reader?: string,
): string {
  const parts: string[] = [];
  const name = a.spec.name;
  const satisfying = satisfyingDecisions(a.decisions);
  switch (a.status) {
    case "not_applicable":
      parts.push(`${name} does not apply to this case.`);
      break;
    case "withdrawn":
      parts.push(a.removedBy ? `${name} was removed.` : `${name} no longer applies.`);
      break;
    case "waived":
      if (a.waiver) {
        parts.push(
          `Waived by ${actorName(state.names.actors, a.waiver.by, reader)} on ${formatDate(a.waiver.at)}: ${stop(a.waiver.reason)}`,
        );
      }
      break;
    case "satisfied":
      parts.push(...satisfying.map((d) => decisionSentence(state.names.actors, d, reader)));
      parts.push(...reconfirmationSentences(a, analysis, state, reader));
      break;
    case "needs_reconfirmation":
      parts.push(...reconfirmationSentences(a, analysis, state, reader));
      parts.push(whoSentence(a, state, reader));
      if (a.decisions.needed > 1) parts.push(`${remaining(a).sentence}.`);
      break;
    case "blocked": {
      const waits = dependencyNames(analysis, a);
      if (waits.length) parts.push(`${name} waits for ${joinNames(waits)}.`);
      for (const r of a.pendingReturns) {
        const decision = state.decisions.find((d) => d.id === r.decisionId);
        const who = decision
          ? capitalize(actorName(state.names.actors, decision.deciderId, reader))
          : name;
        parts.push(
          `${who} returned ${requirementName(analysis, r.requirementId)} on ${formatDate(r.at)}, and ${name} waits for it to be resubmitted.`,
        );
      }
      parts.push(...reconfirmationSentences(a, analysis, state, reader));
      break;
    }
    default: {
      parts.push(whoSentence(a, state, reader));
      if (a.decisions.needed > 1) parts.push(`${remaining(a).sentence}.`);
      if (a.evidence.needs.length && a.evidence.missing.length < a.evidence.needs.length) {
        parts.push(`${name} needs ${needsSentence(a.evidence.needs)}.`);
      }
      parts.push(...a.evidence.missing);
    }
  }
  parts.push(...returnSentences(a, analysis, state, reader));
  parts.push(...a.evidence.stale);
  if (a.dueAt && isWorkable(a.status)) parts.push(dueSentence(a.dueAt, now));
  return parts.join(" ");
}

export function barredSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader?: string,
): { actorId: string; reason: string }[] {
  return [...a.barred]
    .sort(([x], [y]) => byCodeUnit(x, y))
    .map(([actorId, otherId]) => ({
      actorId,
      reason: `${capitalize(actorName(state.names.actors, actorId, reader))} cannot decide ${a.spec.name} because ${actorId === reader ? "you" : "they"} decided ${requirementName(analysis, otherId)}.`,
    }));
}

export function milestoneExplanation(id: string, analysis: CaseAnalysis): string {
  const m = analysis.milestones.get(id);
  if (!m) return "";
  if (m.reached) return `${milestoneName(analysis, id)} has been reached.`;
  return `${milestoneName(analysis, id)} waits for ${joinNames(m.blockedBy.map((r) => requirementName(analysis, r)))}.`;
}

/** A Stage with its status and the Requirements open in it. */
export type StageStanding = Stage & Pick<StageEvaluation, "status" | "open">;

export function stageExplanation(stage: StageStanding, analysis: CaseAnalysis): string {
  const { name, status, open, entersWhen } = stage;
  if (status === "complete") return `${name} is complete.`;
  if (status === "not_entered") {
    return entersWhen
      ? `${name} starts when ${milestoneName(analysis, entersWhen)} is reached.`
      : `${name} has not started.`;
  }
  return open.length
    ? `${name} is active with ${joinNames(open.map((r) => requirementName(analysis, r)))} open.`
    : `${name} is active.`;
}

/** What blocks completion: each final Milestone, what it waits for, and what those wait for in turn. */
export function blockers(analysis: CaseAnalysis, state: CaseState, now: Date): string[] {
  if (analysis.ended) return [refusals.ended(analysis.ended.state, analysis.ended.at).message];
  const out: string[] = [];
  const seen = new Set<string>();
  const explain = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const a = analysis.requirements.get(id);
    if (!a) return;
    const name = a.spec.name;
    if (a.status === "blocked") {
      out.push(`${name} waits for ${joinNames(waitsFor(analysis, a))}.`);
      for (const r of a.blockedByRequirements) explain(r);
      for (const m of a.blockedByMilestones) {
        for (const r of analysis.milestones.get(m)?.blockedBy ?? []) explain(r);
      }
      for (const r of a.pendingReturns) explain(r.requirementId);
    } else if (a.status === "needs_reconfirmation") {
      out.push(`${name} needs to be reconfirmed.`);
    } else if (a.status === "open") {
      out.push(`${name} is still open.`);
    }
  };
  for (const m of analysis.normalized.milestones.values()) {
    if (!m.final) continue;
    const status = analysis.milestones.get(m.id);
    if (!status || status.reached) continue;
    out.push(milestoneExplanation(m.id, analysis));
    for (const r of status.blockedBy) explain(r);
  }
  for (const a of analysis.requirements.values()) {
    if (!isActive(a)) continue;
    for (const policy of policiesInForce(state, a.spec.cites ?? [], now).missing) {
      out.push(refusals.noPolicyVersion(policy, a.spec.name).message);
    }
  }
  return out;
}
