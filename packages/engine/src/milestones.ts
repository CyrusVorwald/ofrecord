import type { Evaluation } from "@ofrecord/schemas";

/** The ids of the Milestones an evaluation reports reached, in definition order. */
export const reachedMilestones = (e: Evaluation): string[] =>
  e.milestones.filter((m) => m.reached).map((m) => m.id);

/**
 * What changed between two lists of reached Milestone ids: those reached since, in the order of
 * `after`, and those lost since, in the order of `before`.
 */
export function milestoneDelta(
  before: readonly string[],
  after: readonly string[],
): { reached: string[]; lost: string[] } {
  const was = new Set(before);
  const is = new Set(after);
  return {
    reached: after.filter((id) => !was.has(id)),
    lost: before.filter((id) => !is.has(id)),
  };
}
