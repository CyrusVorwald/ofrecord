import type { DecisionRef, RequirementEvaluation } from "@ofrecord/schemas";
import { describeTests } from "../findings.ts";
import type { CaseState, Decision } from "../state.ts";
import { count, daysBetween, formatDate, joinNames, kindLabel, renderLiteral } from "../text.ts";
import { askedOf } from "./actions.ts";
import { factOf, matchesTests } from "./applicability.ts";
import type { Trigger } from "./decisions.ts";
import { evidenceLabel, needsSentence } from "./evidence.ts";
import { policiesInForce } from "./policies.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/** Plain-language sentences for every state (docs/product-principles.md, 8). */
export const actorName = (state: CaseState, id: string): string =>
  state.names.actors[id] ?? "Someone";
const attributeName = (state: CaseState, slug: string) => state.names.attributes[slug] ?? slug;
export const requirementName = (analysis: CaseAnalysis, id: string): string =>
  analysis.requirements.get(id)?.spec.name ?? analysis.normalized.requirements.get(id)?.name ?? id;
const milestoneName = (analysis: CaseAnalysis, id: string) =>
  analysis.normalized.milestones.get(id)?.name ?? id;

export { policiesInForce };

export const decisionRef = (d: Decision): DecisionRef => ({
  id: d.id,
  actorId: d.actorId,
  deciderId: d.deciderId,
  outcome: d.outcome,
  at: d.at.toISOString(),
});

/** "Sam Lee chose Approve on 1 May 2026."; "Lee Park chose Approve on behalf of Sam Lee on 1 May 2026." */
function decisionSentence(state: CaseState, d: Decision): string {
  const by =
    d.deciderId === d.actorId
      ? actorName(state, d.actorId)
      : `${actorName(state, d.actorId)} on behalf of ${actorName(state, d.deciderId)}`;
  return `${by} chose ${d.outcome} on ${formatDate(d.at)}.`;
}

/** Why a Requirement applies, does not apply, was added, or was removed. */
export function whyRequired(a: RequirementAnalysis, state: CaseState, now: Date): string {
  const name = a.spec.name;
  const { inForce, missing } = policiesInForce(state, a.spec.cites ?? [], now);
  const policyNames = [
    ...inForce.map((p) => p.name),
    ...missing.map((m) => `${m} (no version in force today)`),
  ];
  const under = policyNames.length ? `, under ${joinNames(policyNames)}` : "";
  if (a.removedBy) {
    return `${name} was removed by ${actorName(state, a.removedBy.by)} on ${formatDate(a.removedBy.at)}${a.removedBy.reason ? `: ${a.removedBy.reason}` : "."}`;
  }
  const tests = a.matchedTests;
  if (tests.length === 0) {
    const added =
      a.addedBy && !a.addedBy.byMigration
        ? `${name} was added by ${actorName(state, a.addedBy.by)} on ${formatDate(a.addedBy.at)}${a.addedBy.reason ? `: ${a.addedBy.reason}` : "."}`
        : `${name} applies to every case${under}.`;
    return a.spec.description ? `${added} ${a.spec.description}` : added;
  }
  const rule = joinNames(tests.map((t) => describeTests(attributeName(state, t.attribute), t.is)));
  const fact = (t: (typeof tests)[number]) =>
    `${attributeName(state, t.attribute)} is ${renderLiteral(factOf(state.facts, t.attribute))}`;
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
): string {
  const after = `after ${actorName(state, d.deciderId)} decided ${a.spec.name} on ${formatDate(d.at)}`;
  switch (t.kind) {
    case "evidence": {
      const item = analysis.evidence.byId.get(t.evidenceId);
      const label = item ? evidenceLabel(item, state.names) : { text: "evidence", named: false };
      return `${label.named ? label.text : `The ${label.text}`} changed ${after}.`;
    }
    case "fact":
      return `${attributeName(state, t.attribute)} changed ${after}.`;
    case "dependency":
      return `${requirementName(analysis, t.requirementId)} was ${t.change.kind === "returned" ? "returned" : "reopened"} ${after}.`;
    default:
      return `The process changed ${after}.`;
  }
}

const workable = (status: string) =>
  status === "open" || status === "blocked" || status === "needs_reconfirmation";

/** "1 of 2 reviews; 1 pending"; empty when one decision is all that is needed. */
export function remaining(a: RequirementAnalysis): RequirementEvaluation["remaining"] {
  const needed = a.decisions.needed;
  const decided = Math.min(a.decisions.deciders.size, needed);
  const pending = workable(a.status) ? Math.max(0, needed - decided) : 0;
  const label = kindLabel[a.spec.kind] ?? "decision";
  const sentence = needed > 1 ? `${decided} of ${count(needed, label)}; ${pending} pending` : "";
  return { needed, decided, pending, sentence };
}

/** Who is asked and has not yet decided, excluding anyone a separation-of-duties rule bars. */
export function waitingOn(a: RequirementAnalysis, state: CaseState): string[] {
  return askedOf(a, state).filter((id) => !a.decisions.deciders.has(id) && !a.barred.has(id));
}

function whoSentence(a: RequirementAnalysis, state: CaseState): string {
  const asked = waitingOn(a, state);
  if (asked.length > 0) return `Waiting on ${joinNames(asked.map((id) => actorName(state, id)))}.`;
  if ("role" in a.spec.assignment) {
    const role = state.names.roles?.[a.spec.assignment.role] ?? a.spec.assignment.role;
    return `Waiting on anyone with the ${role} role.`;
  }
  return "No one is currently able to decide this.";
}

function deadlineSentence(a: RequirementAnalysis, now: Date): string | null {
  if (!a.dueAt) return null;
  if (a.overdue) {
    const days = daysBetween(a.dueAt, now);
    return days === 0 ? "It was due today." : `It was due ${count(days, "day")} ago.`;
  }
  return `It is due on ${formatDate(a.dueAt)}.`;
}

function returnSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
): string[] {
  if (a.status !== "open" && a.status !== "blocked") return [];
  return state.changes.flatMap((c) => {
    if (c.kind !== "returned" || c.requirementId !== a.id || c.sequence < a.decisions.lastReset) {
      return [];
    }
    const decision = state.decisions.find((d) => d.id === c.decisionId);
    if (!decision) return [];
    return [
      `${actorName(state, decision.deciderId)} returned it from ${requirementName(analysis, c.byRequirementId)} on ${formatDate(c.at)}${decision.rationale ? `: ${decision.rationale}` : "."}`,
    ];
  });
}

function reconfirmationSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
): string[] {
  const parts: string[] = [];
  for (const [id, triggers] of a.decisions.affected) {
    const d = a.decisions.counted.find((x) => x.id === id) as Decision;
    parts.push(...triggers.map((t) => triggerSentence(t, d, a, analysis, state)));
  }
  if (parts.length) parts.push(`${a.spec.name} needs to be reconfirmed, or decided again.`);
  return parts;
}

export function statusExplanation(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
): string {
  const parts: string[] = [];
  const name = a.spec.name;
  const satisfying = a.decisions.counted.filter(
    (d) => d.effect === "satisfies" && !a.decisions.affected.has(d.id),
  );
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
          `Waived by ${actorName(state, a.waiver.by)} on ${formatDate(a.waiver.at)}: ${a.waiver.reason}`,
        );
      }
      break;
    case "satisfied":
      parts.push(...satisfying.map((d) => decisionSentence(state, d)));
      parts.push(...reconfirmationSentences(a, analysis, state));
      break;
    case "needs_reconfirmation":
      parts.push(...reconfirmationSentences(a, analysis, state));
      parts.push(whoSentence(a, state));
      if (a.decisions.needed > 1) parts.push(`${remaining(a).sentence}.`);
      break;
    case "blocked": {
      const waits = [
        ...a.blockedByRequirements.map((id) => requirementName(analysis, id)),
        ...a.blockedByMilestones.map((id) => `the ${milestoneName(analysis, id)} milestone`),
      ];
      if (waits.length) parts.push(`${name} waits for ${joinNames(waits)}.`);
      for (const r of a.pendingReturns) {
        const decision = state.decisions.find((d) => d.id === r.decisionId);
        const who = decision ? actorName(state, decision.deciderId) : name;
        parts.push(
          `${who} returned ${requirementName(analysis, r.requirementId)} on ${formatDate(r.at)}, and ${name} waits for it to be resubmitted.`,
        );
      }
      parts.push(...reconfirmationSentences(a, analysis, state));
      break;
    }
    default: {
      parts.push(whoSentence(a, state));
      if (a.decisions.needed > 1) parts.push(`${remaining(a).sentence}.`);
      if (a.evidence.needs.length && a.evidence.missing.length < a.evidence.needs.length) {
        parts.push(`${name} needs ${needsSentence(a.evidence.needs)}.`);
      }
      parts.push(...a.evidence.missing);
    }
  }
  parts.push(...returnSentences(a, analysis, state));
  parts.push(...a.evidence.stale);
  const deadline = deadlineSentence(a, now);
  if (deadline && workable(a.status)) parts.push(deadline);
  return parts.join(" ");
}

export function barredSentences(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
): { actorId: string; reason: string }[] {
  return [...a.barred]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([actorId, otherId]) => ({
      actorId,
      reason: `${actorName(state, actorId)} cannot decide ${a.spec.name} because they decided ${requirementName(analysis, otherId)}.`,
    }));
}

export function milestoneExplanation(id: string, analysis: CaseAnalysis): string {
  const m = analysis.milestones.get(id);
  if (!m) return "";
  if (m.reached) return `${milestoneName(analysis, id)} has been reached.`;
  return `${milestoneName(analysis, id)} waits for ${joinNames(m.blockedBy.map((r) => requirementName(analysis, r)))}.`;
}

export function stageExplanation(
  status: string,
  stageName: string,
  open: string[],
  entersWhen: string | undefined,
  analysis: CaseAnalysis,
): string {
  if (status === "complete") return `${stageName} is complete.`;
  if (status === "not_entered") {
    return entersWhen
      ? `${stageName} starts when ${milestoneName(analysis, entersWhen)} is reached.`
      : `${stageName} has not started.`;
  }
  return open.length
    ? `${stageName} is active with ${joinNames(open.map((r) => requirementName(analysis, r)))} open.`
    : `${stageName} is active.`;
}

/** What blocks completion: each final Milestone, what it waits for, and what those wait for in turn. */
export function blockers(analysis: CaseAnalysis, state: CaseState, now: Date): string[] {
  if (analysis.ended) {
    return [`This case ended on ${formatDate(analysis.ended.at)} as ${analysis.ended.state}.`];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const explain = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const a = analysis.requirements.get(id);
    if (!a) return;
    const name = a.spec.name;
    if (a.status === "blocked") {
      const waits = [
        ...a.blockedByRequirements.map((r) => requirementName(analysis, r)),
        ...a.blockedByMilestones.map((m) => `the ${milestoneName(analysis, m)} milestone`),
        ...a.pendingReturns.map(
          (r) => `${requirementName(analysis, r.requirementId)} to be resubmitted`,
        ),
      ];
      out.push(`${name} waits for ${joinNames(waits)}.`);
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
    if (!a.present || !a.applies) continue;
    for (const policy of policiesInForce(state, a.spec.cites ?? [], now).missing) {
      out.push(
        `No version of ${policy} is in force today, so ${a.spec.name} cannot be decided yet.`,
      );
    }
  }
  return out;
}
