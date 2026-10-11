/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

import type { Refusal, Requirement } from "@ofrecord/schemas";
import { addEvidenceDenied } from "./commands/data.ts";
import { conditionRequirements } from "./evaluate/conditions.ts";
import {
  analyzeEvidence,
  type DocumentTarget,
  documentTarget,
  type StaleReason,
  staleSentence,
  supersededSentence,
} from "./evaluate/evidence.ts";
import { analyze, ordered, requirementOrder, requirementSpecOf } from "./evaluate/requirements.ts";
import { type Assignment, assignments as project } from "./projections.ts";
import { refusals } from "./refusals.ts";
import type { Actor, CaseState } from "./state.ts";

export {
  type AskKind,
  askStanding,
  CHECK_ADVICE,
  checkDecidedSentence,
  checkDecideNote,
  checkedFor,
  heldPrompt,
  heldSentence,
  overrideConfirmation,
  overrideSentence,
  provingSentence,
  requesterSentence,
  requesterSummary,
  reviewerSentences,
  type StoredRun,
  trackRecordSentence,
} from "./check-sentences.ts";
export { commandAuthority } from "./commands/context.ts";
export type { CommandInput, HistoryEntry, Result } from "./commands/run.ts";
export { historyCommand, preview, run, startCase } from "./commands/run.ts";
export { addCalendar, parseDay } from "./dates.ts";
export { isSatisfying, normalize } from "./definition.ts";
export { definitionChanges } from "./definition-changes.ts";
export { attributeUses, definitionSentences } from "./definition-sentences.ts";
export { consequence, difference } from "./difference.ts";
export { checkOutcome, isPerson } from "./evaluate/actions.ts";
/** What a list of delegations says of each, and where it stands now (2). */
export { delegationSentence, delegationStanding } from "./evaluate/delegations.ts";
/**
 * The sentence a page shows for a Decision, for a reader, an explanation with its deadline, and
 * whom a list row's Requirement waits on and by when.
 */
export {
  decisionSentence,
  dueText,
  explanationWithDue,
  waitingOnPhrase,
} from "./evaluate/explain.ts";
export { asks, evaluate } from "./evaluate/index.ts";
export { dueAtOf, endOf } from "./evaluate/requirements.ts";
export {
  type HistoryNameFields,
  type HistoryNames,
  type HistorySentenceEntry,
  historyLabels,
  historyNameFields,
  historySentence,
  historyStateSentence,
  openSentence,
  standingSentence,
  startSentence,
} from "./history-sentence.ts";
export {
  type AssignmentNoticeKind,
  type InboxReasonKind,
  inboxReason,
  noticeLead,
} from "./notices.ts";
export type { Assignment, ClosedReason } from "./projections.ts";
export { closedReason, storedStatus } from "./projections.ts";
export { caseChanged, intakeDiffers, refusals } from "./refusals.ts";
export {
  ASKS_LINE,
  ASKS_UNAVAILABLE,
  type AskSubject,
  askStandingSentence,
  askTally,
  askText,
  returnedLead,
} from "./return-ask-sentences.ts";
export type * from "./state.ts";
export { isPending, isWorkable } from "./status.ts";
/**
 * The one date format, number grouping, list of names, and full stop after a typed reason the
 * product shows (the engine's sentences, the emailed notices, and the emailed page), the one
 * string order: by UTF-16 code unit, never by locale, and the one canonical JSON.
 */
export {
  byCodeUnit,
  canonical,
  formatDate,
  formatDateTime,
  formatInstant,
  groupDigits,
  joinNames,
  stop,
} from "./text.ts";
export { memberKey, verify } from "./verify.ts";
export { raisedFrom, risesToDecide, unavailableSentence } from "./verify-checks.ts";
export { requirementSpecOf };

/**
 * The Requirements a decision choosing `outcome` on `requirementId` with `text` would set as its
 * Condition (2), none for an Outcome that sets none: the service resolves who they ask before the
 * command runs, as it does for a Requirement written inline.
 */
export function conditionRequirementsOf(
  state: CaseState,
  requirementId: string,
  outcome: string,
  text: string | undefined,
): Requirement[] {
  const o = requirementSpecOf(state)(requirementId)?.outcomes.find((x) => x.name === outcome);
  if (o?.effect !== "satisfies_with_condition" || !o.condition || !text?.trim()) return [];
  return conditionRequirements(state, requirementId, o.condition, text);
}

/** The desired Assignments for a Case as it stands; the service re-projects on Role grant changes. */
export function assignments(state: CaseState, now: Date): Assignment[] {
  return project(analyze(state, now), state);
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
 * Why the Actor may not add a file toward a Requirement, by `add-evidence`'s own check, so the
 * service refuses before it reads the file; null when they may.
 */
export const addFileRefusal = (
  state: CaseState,
  requirementId: string,
  actor: Actor,
  now: Date,
): Refusal | null =>
  addEvidenceDenied({ state, analysis: analyze(state, now), actor }, requirementId);

/** Where one Evidence item stands: why it is stale, if it is, and the item that superseded it. */
interface EvidenceStanding {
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
  const specOf = requirementSpecOf(state);
  return new Map(
    [...analysis.byId.values()].map((item) => {
      const stale = analysis.superseded.has(item.id) ? null : (analysis.stale.get(item.id) ?? null);
      return [
        item.id,
        {
          stale,
          staleSentence: stale
            ? staleSentence(
                item,
                stale,
                state.names,
                item.requirementId
                  ? (specOf(item.requirementId)?.name ?? item.requirementId)
                  : undefined,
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
