import type { Difference, Evaluation } from "@ofrecord/schemas";
import { isGone, isSettled, isWorkable } from "./status.ts";
import { capitalize, joinNames } from "./text.ts";

/** What a command changes, structured and in sentences (docs/case-model.md, Commands). */
export const NOTHING_CHANGES = "Nothing about this case changes.";

/** The difference of a command that changes nothing, such as a migration to identical content. */
export const noDifference = (): Difference => ({
  introduced: [],
  withdrawn: [],
  reopened: [],
  needsReconfirmation: [],
  remainsValid: [],
  milestonesReached: [],
  milestonesLost: [],
  sentences: [NOTHING_CHANGES],
});

export function difference(before: Evaluation, after: Evaluation): Difference {
  const prior = new Map(before.requirements.map((r) => [r.id, r]));
  const names = new Map(after.requirements.map((r) => [r.id, r.name]));
  const introduced: string[] = [];
  const withdrawn: string[] = [];
  const reopened: string[] = [];
  const needsReconfirmation: string[] = [];
  const remainsValid: string[] = [];
  for (const r of after.requirements) {
    const p = prior.get(r.id);
    const wasPresent = p !== undefined && !isGone(p.status);
    const isPresent = !isGone(r.status);
    const affected = r.needsReconfirmation.length > 0;
    const wasAffected = (p?.needsReconfirmation.length ?? 0) > 0;
    if (!wasPresent && isPresent && isWorkable(r.status)) introduced.push(r.id);
    else if (wasPresent && !isPresent) withdrawn.push(r.id);
    else if (p && isSettled(p.status) && isWorkable(r.status) && !affected) {
      reopened.push(r.id);
    }
    if (affected && !wasAffected) needsReconfirmation.push(r.id);
    if (p?.status === "satisfied" && r.status === "satisfied") remainsValid.push(r.id);
  }
  for (const p of before.requirements) {
    if (!names.has(p.id) && !isGone(p.status)) {
      withdrawn.push(p.id);
      names.set(p.id, p.name);
    }
  }
  const reachedBefore = new Set(before.milestones.filter((m) => m.reached).map((m) => m.id));
  const reachedAfter = new Set(after.milestones.filter((m) => m.reached).map((m) => m.id));
  const milestonesReached = after.milestones
    .filter((m) => m.reached && !reachedBefore.has(m.id))
    .map((m) => m.id);
  const milestonesLost = before.milestones
    .filter((m) => m.reached && !reachedAfter.has(m.id))
    .map((m) => m.id);
  const ended = after.ended && !before.ended ? after.ended.state : undefined;
  const milestoneNames = new Map(
    [...before.milestones, ...after.milestones].map((m) => [m.id, m.name]),
  );

  const name = (id: string) => names.get(id) ?? id;
  const milestone = (id: string) => milestoneNames.get(id) ?? id;
  const clauses: string[] = [];
  if (introduced.length) clauses.push(`introduces ${joinNames(introduced.map(name))}`);
  if (withdrawn.length) clauses.push(`withdraws ${joinNames(withdrawn.map(name))}`);
  if (reopened.length) clauses.push(`reopens ${joinNames(reopened.map(name))}`);
  if (needsReconfirmation.length) {
    clauses.push(`requires ${joinNames(needsReconfirmation.map(name))} to reconfirm`);
  }
  const sentences: string[] = [];
  if (clauses.length) sentences.push(`This ${joinNames(clauses)}.`);
  // "Remains valid" is worth saying only when some Decision was at stake.
  const atStake = needsReconfirmation.length > 0;
  if (remainsValid.length && atStake) {
    sentences.push(
      `${joinNames(remainsValid.map(name))} ${remainsValid.length === 1 ? "remains" : "remain"} valid.`,
    );
  }
  const milestoneClauses: string[] = [];
  if (milestonesReached.length) {
    milestoneClauses.push(`reaches ${joinNames(milestonesReached.map(milestone))}`);
  }
  if (ended) milestoneClauses.push(`ends the case as ${ended}`);
  if (milestoneClauses.length) sentences.push(capitalize(`this ${joinNames(milestoneClauses)}.`));
  if (milestonesLost.length) {
    sentences.push(`${joinNames(milestonesLost.map(milestone))} would no longer be reached.`);
  }

  return {
    introduced,
    withdrawn,
    reopened,
    needsReconfirmation,
    remainsValid: atStake ? remainsValid : [],
    milestonesReached,
    milestonesLost,
    ...(ended ? { ended } : {}),
    sentences,
  };
}
