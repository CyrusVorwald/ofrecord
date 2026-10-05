/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

import type { ProcessDefinition, Refusal } from "@ofrecord/schemas";
import { migrationPlan as plan } from "./commands/lifecycle.ts";
import { addEvidenceRefusal } from "./evaluate/actions.ts";
import {
  analyzeEvidence,
  type DocumentTarget,
  documentTarget,
  type StaleReason,
  staleSentence,
  supersededSentence,
} from "./evaluate/evidence.ts";
import {
  analyze,
  ordered,
  requirementNameOf,
  requirementOrder,
  requirementSpecOf,
} from "./evaluate/requirements.ts";
import { type Assignment, assignments as project } from "./projections.ts";
import { refusals } from "./refusals.ts";
import type { Actor, CaseState } from "./state.ts";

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
export { defaultOutcomes, needsRationale, normalize, normalizeRequirement } from "./definition.ts";
export { definitionChanges } from "./definition-changes.ts";
export { attributeUses, definitionSentences } from "./definition-sentences.ts";
export { type Act, consequence, difference, noDifference } from "./difference.ts";
export { isPerson } from "./evaluate/actions.ts";
export type { DocumentTarget, StaleReason } from "./evaluate/evidence.ts";
/**
 * The sentence a page shows for a Decision, for a reader, an explanation with its deadline, and
 * whom a list row's Requirement waits on.
 */
export { decisionSentence, explanationWithDue, waitingOnPhrase } from "./evaluate/explain.ts";
export { asks, evaluate } from "./evaluate/index.ts";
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

/**
 * Every current Evidence item on a Case, which a decision cites in every channel (docs/api-surface
 * .md, `decide`): each item no later one supersedes, those bound toward no Requirement first, then
 * by Requirement in the Case's order, each group in the order the items were added.
 */
export function decisionEvidenceIds(state: CaseState): string[] {
  const s = ordered(state);
  const superseded = analyzeEvidence(s).superseded;
  const rank = new Map(requirementOrder(s).map((id, i) => [id, i + 1]));
  const rankOf = (id: string | undefined) => (id ? (rank.get(id) ?? rank.size + 1) : 0);
  return s.evidence
    .filter((e) => !superseded.has(e.id))
    .sort((a, b) => rankOf(a.requirementId) - rankOf(b.requirementId))
    .map((e) => e.id);
}

/**
 * Where a file of a document type goes toward a Requirement of a Case, the one rule every channel
 * adds a file by (docs/documents.md, Versions on Cases), or why it cannot go there.
 */
export function fileTarget(
  state: CaseState,
  requirementId: string,
  type: string,
): DocumentTarget | Refusal {
  const s = ordered(state);
  const requirement = requirementSpecOf(s)(requirementId);
  if (!requirement) return refusals.unknownRequirement();
  return (
    documentTarget(requirement, analyzeEvidence(s), s, type) ??
    refusals.typeNotNeeded(requirement.name, s.names.documentTypes[type])
  );
}

/**
 * Why the Actor may not add a file toward a Requirement, by `add-evidence`'s rule, so the service
 * refuses before it reads the file; null when they may.
 */
export function addFileRefusal(
  state: CaseState,
  requirementId: string,
  actor: Actor,
  now: Date,
): Refusal | null {
  const a = analyze(state, now).requirements.get(requirementId);
  return a ? addEvidenceRefusal(a, actor, state) : refusals.unknownRequirement();
}

/** Where one Evidence item stands: why it is stale, if it is, and the item that superseded it. */
export interface EvidenceStanding {
  stale: StaleReason | null;
  /** Why it is stale as a person reads it, naming the Requirement it was bound toward, if any. */
  staleSentence: string | null;
  supersededBy: string | null;
  /** "The quote was replaced by a newer version.", for an item a later one superseded. */
  supersededSentence: string | null;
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
          supersededSentence: analysis.superseded.has(item.id)
            ? supersededSentence(item, state.names)
            : null,
        },
      ];
    }),
  );
}
