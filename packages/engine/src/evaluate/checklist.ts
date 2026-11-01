import type { ChecklistLine } from "@ofrecord/schemas";
import type { CaseState } from "../state.ts";
import { isWorkable } from "../status.ts";
import { capitalize, count, joinNames, theMilestone } from "../text.ts";
import { barredRefusal } from "./actions.ts";
import { dueSentenceOf, remaining } from "./explain.ts";
import { actorName, milestoneName, requirementName, waitsFor } from "./names.ts";
import { type CaseAnalysis, type RequirementAnalysis, waitingOn } from "./requirements.ts";

/**
 * What must be true before a decision completes a Requirement, one line per condition it has, as
 * GitHub's merge box lists its conditions above Merge (docs/case-model.md, Evaluation): what it
 * waits for, its evidence, separation of duties, its deadline, and who else must decide. Its
 * Checks' line is the service's, which holds the runs (`checksLine`). Empty once it is no longer
 * to be worked. `mayAct` says the reader may decide it, so the lines speak to them.
 */
export function checklistOf(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  now: Date,
  reader: string | undefined,
  mayAct: boolean,
): ChecklistLine[] {
  if (!isWorkable(a.status) || analysis.ended) return [];
  const you = mayAct ? reader : undefined;
  return [
    ...dependencyLines(a, analysis),
    ...evidenceLines(a),
    ...separationLines(a, analysis, state, reader, mayAct),
    ...deadlineLines(a, state, now),
    ...otherLines(a, state, you),
  ];
}

/**
 * One line above a decision's conditions, as GitHub's merge box heads its list ("Merging is
 * blocked"): "Ready to decide." when every line holds, else how many do not, "2 things to look at
 * before you decide.", since an unmet line such as a passed deadline does not stop the decision.
 * Undefined with no lines. Every surface shows it above the same lines: the web app, the emailed
 * page, and the Teams card.
 */
export function checklistSummary(lines: readonly ChecklistLine[]): string | undefined {
  if (lines.length === 0) return undefined;
  // The Checks' line stands for each Check in the way, one thing each, as its list says them.
  const unmet = lines.filter((l) => !l.met).reduce((n, l) => n + (l.things ?? 1), 0);
  return unmet === 0
    ? "Ready to decide."
    : `${count(unmet, "thing")} to look at before you decide.`;
}

/** "Budget review is satisfied.", or, while it waits, "Approval waits for Budget review." */
function dependencyLines(a: RequirementAnalysis, analysis: CaseAnalysis): ChecklistLine[] {
  const waits = waitsFor(analysis, a);
  if (waits.length)
    return [
      {
        kind: "dependencies",
        met: false,
        sentence: `${a.spec.name} waits for ${joinNames(waits)}.`,
      },
    ];
  const requirements = a.spec.requirementDependencies.flatMap((id) => {
    const status = analysis.requirements.get(id)?.status;
    if (status !== "satisfied" && status !== "waived") return [];
    const name = requirementName(analysis, id);
    return [status === "satisfied" ? `${name} is satisfied.` : `${name} was waived.`];
  });
  const milestones = a.spec.milestoneDependencies.flatMap((id) =>
    analysis.milestones.get(id)?.reached
      ? [`${capitalize(theMilestone(milestoneName(analysis, id)))} is reached.`]
      : [],
  );
  return [...requirements, ...milestones].map((sentence) => ({
    kind: "dependencies" as const,
    met: true,
    sentence,
  }));
}

/** Each document still missing or stale, else that everything it asks for is added. */
function evidenceLines(a: RequirementAnalysis): ChecklistLine[] {
  const { needs, missing, stale } = a.evidence;
  if (needs.length === 0 && stale.length === 0) return [];
  const unmet = [...missing, ...stale];
  if (unmet.length)
    return unmet.map((sentence) => ({ kind: "evidence" as const, met: false, sentence }));
  return [
    {
      kind: "evidence",
      met: true,
      sentence: `Everything it asks for is added: ${joinNames(needs)}.`,
    },
  ];
}

/**
 * Separation of duties, where the Requirement has it: to a reader who may decide, "You did not
 * submit this case or decide Budget review."; to one it bars, the engine's refusal; to anyone
 * else, the rule: "Someone who did not submit this case decides."
 */
function separationLines(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  state: CaseState,
  reader: string | undefined,
  mayAct: boolean,
): ChecklistLine[] {
  const rules = [
    ...(a.spec.distinctFromSubmitter ? ["submit this case"] : []),
    ...(a.spec.distinctFrom ?? []).map((id) => `decide ${requirementName(analysis, id)}`),
  ];
  if (rules.length === 0) return [];
  const rule = joinNames(rules, "or");
  if (reader && a.barred.has(reader)) {
    const who = capitalize(actorName(state.names.actors, reader, reader));
    const sentence = barredRefusal(analysis, a, reader, who, "you").message;
    return [{ kind: "separation", met: false, sentence }];
  }
  const sentence = mayAct
    ? `You did not ${rule}.`
    : `${a.spec.name} is decided by someone who did not ${rule}.`;
  return [{ kind: "separation", met: true, sentence }];
}

/** The deadline as the Requirement says it, met until it passes. */
function deadlineLines(a: RequirementAnalysis, state: CaseState, now: Date): ChecklistLine[] {
  const sentence = dueSentenceOf(a, state, now);
  return sentence ? [{ kind: "deadline", met: !a.overdue, sentence }] : [];
}

/**
 * Who else must decide, for a Requirement that needs more than one decision: to a reader who may
 * decide, "Your decision completes Approval." or "After yours, 1 more approval is needed. Sam Lee
 * is asked."; to anyone else, "2 more approvals are needed."
 */
function otherLines(
  a: RequirementAnalysis,
  state: CaseState,
  reader: string | undefined,
): ChecklistLine[] {
  if (a.decisions.needed <= 1) return [];
  const { pending } = remaining(a);
  const waiting = waitingOn(a);
  const after = reader && waiting.includes(reader) ? pending - 1 : pending;
  if (after <= 0)
    return [
      {
        kind: "others",
        met: true,
        sentence: reader
          ? `Your decision completes ${a.spec.name}.`
          : `${a.spec.name} has the decisions it needs.`,
      },
    ];
  const more = `${count(after, `more ${a.spec.kind}`)} ${after === 1 ? "is" : "are"} needed.`;
  const others = waiting
    .filter((id) => id !== reader)
    .map((id) => actorName(state.names.actors, id));
  const asked = others.length
    ? ` ${joinNames(others)} ${others.length === 1 ? "is" : "are"} asked.`
    : "";
  return [
    {
      kind: "others",
      met: false,
      sentence:
        reader && after < pending ? `After yours, ${more}${asked}` : `${capitalize(more)}${asked}`,
    },
  ];
}
