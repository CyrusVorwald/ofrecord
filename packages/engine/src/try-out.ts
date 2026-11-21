import { groupDigits } from "@ofrecord/schemas/number-format";
import { checksOf } from "./checks.ts";
import { evaluate } from "./evaluate/index.ts";
import type { CaseState } from "./state.ts";
import { isWorkable } from "./status.ts";
import { count } from "./text.ts";

/** "4 of 4 requirements apply. Nothing was saved or sent." */
export const tryOutSummary = (applying: number, total: number): string =>
  `${groupDigits(String(applying))} of ${count(total, "step")} ${applying === 1 ? "applies" : "apply"}. Nothing was saved or sent.`;

/**
 * What a definition does to one case, as the editor's Try it shows it (wave 7, AU-1; GitHub's
 * rulesets evaluate without enforcing): each Requirement with whether it applies and why, where it
 * stands and whom it asks, and its deadline; each Milestone's explanation; and each Check, said as
 * one that would run, since a try-out calls no model. Pure: the caller writes nothing.
 */
export function tryOut(state: CaseState, now: Date) {
  const evaluation = evaluate(state, now);
  const requirements = evaluation.requirements.map((r) => {
    const applies = r.status !== "not_applicable" && r.status !== "withdrawn";
    return {
      id: r.id,
      name: r.name,
      status: r.status,
      applies,
      why: r.whyRequired,
      explanation: applies ? r.explanation : null,
      due: r.dueSentence,
      asked: isWorkable(r.status) ? r.eligible : [],
    };
  });
  const applying = requirements.filter((r) => r.applies).length;
  const total = requirements.length;
  return {
    requirements,
    milestones: evaluation.milestones.map(({ id, name, reached, explanation }) => ({
      id,
      name,
      reached,
      explanation,
    })),
    checks: checksOf(state.definition).map(({ check }) => `${check.name} would run.`),
    summary: tryOutSummary(applying, total),
  };
}
