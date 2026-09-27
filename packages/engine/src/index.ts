/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

import type { ProcessDefinition } from "@ofrecord/schemas";
import { migrationPlan as plan } from "./commands/lifecycle.ts";
import { analyzeEvidence, type StaleReason, staleSentence } from "./evaluate/evidence.ts";
import { analyze, ordered, requirementNameOf } from "./evaluate/requirements.ts";
import { type Assignment, assignments as project } from "./projections.ts";
import type { CaseState } from "./state.ts";

export type {
  CommandInput,
  Ended,
  HistoryEntry,
  Opened,
  Preview,
  Refused,
  Result,
  Started,
  StartInput,
} from "./commands/run.ts";
export {
  emptyEvaluation,
  historyCommand,
  preview,
  run,
  startCase,
  targetsJudgement,
} from "./commands/run.ts";
export type { Normalized, NormalizedRequirement } from "./definition.ts";
export { defaultOutcomes, normalize, normalizeRequirement } from "./definition.ts";
export { difference, NOTHING_ELSE_CHANGES, noDifference } from "./difference.ts";
export { isPerson } from "./evaluate/actions.ts";
export type { StaleReason } from "./evaluate/evidence.ts";
/** The sentences a page shows beside an evaluation: a Decision, and a deadline, for a reader. */
export { decisionSentence, dueSentence } from "./evaluate/explain.ts";
export { evaluate } from "./evaluate/index.ts";
export { policiesInForce } from "./evaluate/policies.ts";
export { storedStatus } from "./evaluate/requirements.ts";
export {
  type HistoryNameFields,
  type HistoryNames,
  type HistorySentenceEntry,
  historyNameFields,
  historySentence,
  historyStateSentence,
} from "./history-sentence.ts";
export type { Assignment, CaseEvent, ClosedReason } from "./projections.ts";
export { closedReason } from "./projections.ts";
export { refusals } from "./refusals.ts";
export type * from "./state.ts";
export * from "./status.ts";
/**
 * The one date format, number grouping, list of names, and full stop after a typed reason the
 * product shows (the engine's sentences, the emailed notices, and the emailed page), and the one
 * string order: by UTF-16 code unit, never by locale.
 */
export {
  byCodeUnit,
  formatDate,
  formatDateTime,
  formatInstant,
  groupDigits,
  joinNames,
  stop,
} from "./text.ts";
export { memberKey, verify, verifyRequirement } from "./verify.ts";

/** The desired Assignments for a Case as it stands; the service re-projects on Role grant changes. */
export function assignments(state: CaseState, now: Date): Assignment[] {
  return project(analyze(state, now), state);
}

/** What migrating a Case to `definition` would add, remove, tighten, and leave removed. */
export function migrationPlan(state: CaseState, definition: ProcessDefinition, now: Date) {
  return plan(state, analyze(state, now), definition);
}

/** Where one Evidence item stands: why it is stale, if it is, and the item that superseded it. */
export interface EvidenceStanding {
  stale: StaleReason | null;
  /** Why it is stale as a person reads it, naming the Requirement it was bound toward, if any. */
  staleSentence: string | null;
  supersededBy: string | null;
}

/**
 * The standing of every Evidence item of a Case, keyed by its id: the one definition of stale and
 * superseded (docs/documents.md, Versions on Cases), the same the evaluation's sentences use.
 */
export function evidenceStanding(state: CaseState): Map<string, EvidenceStanding> {
  const analysis = analyzeEvidence(ordered(state));
  const nameOf = requirementNameOf(state);
  return new Map(
    [...analysis.byId.values()].map((item) => {
      const stale = analysis.stale.get(item.id) ?? null;
      return [
        item.id,
        {
          stale,
          staleSentence: stale
            ? staleSentence(
                item,
                stale,
                state.names,
                item.requirementId ? nameOf(item.requirementId) : undefined,
              )
            : null,
          supersededBy: analysis.superseded.get(item.id)?.id ?? null,
        },
      ];
    }),
  );
}
