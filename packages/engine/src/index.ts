/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

import type { Refusal } from "@ofrecord/schemas";
import { EVIDENCE_PER_CASE_MAX } from "@ofrecord/schemas/limits";
import { addEvidenceDenied, evidenceFull } from "./commands/data.ts";

export { conditionRequirementsOf } from "./commands/decide.ts";

import {
  analyzeEvidence,
  citableBy,
  type DocumentTarget,
  documentTarget,
  type StaleReason,
  staleSentence,
  supersededSentence,
} from "./evaluate/evidence.ts";
import { type ExplanationParts, explanationParts } from "./evaluate/explain.ts";
import { analyze, ordered, requirementOrder, requirementSpecOf } from "./evaluate/requirements.ts";
import { type Assignment, assignments as project } from "./projections.ts";
import { refusals } from "./refusals.ts";
import type { Actor, CaseState } from "./state.ts";

export { attributeUses } from "./attribute-references.ts";
export { type AuditTextNames, auditText } from "./audit-text.ts";
export * from "./brief.ts";
export { usFederalHolidays, type WorkingCalendar } from "./calendar.ts";
export { evaluateGate, type GateInput, type Matched as GateMatch } from "./capture-gate.ts";
export * from "./check-sentences.ts";
export type { CommandInput, HistoryEntry, Result } from "./commands/run.ts";
export { decideBlocker, historyCommand, preview, run, startCase } from "./commands/run.ts";
export * from "./context.ts";
export { addCalendar, DAY_MS, dayOf, parseDay } from "./dates.ts";
export { isSatisfying, normalize, offeredOutcomes } from "./definition.ts";
export {
  definitionChanges,
  definitionChangesByPart,
  type PartChange,
  restoredSentence,
  separationTurnedOff,
} from "./definition-changes.ts";
export { definitionSentences } from "./definition-sentences.ts";
export { consequence, difference } from "./difference.ts";
export { checkOutcome, commandAuthority, isPerson, permissions } from "./evaluate/actions.ts";
/** A list row's words for an ask held for its access code, as the case page says them (wave 7). */
export { codeHoldWords } from "./evaluate/code-holds.ts";
/** What a list of delegations says of each, and where it stands now (2). */
export {
  delegationNotice,
  delegationSentence,
  delegationStanding,
} from "./evaluate/delegations.ts";
export {
  documentMissing,
  replacesSentence,
  returnedMissing,
  staleWords,
} from "./evaluate/evidence.ts";
/**
 * The sentence a page shows for a Decision, for a reader, an explanation with its deadline, and
 * whom a list row's Requirement waits on and by when.
 */
export {
  decisionSentence,
  dueShort,
  dueText,
  type ExplanationParts,
  explanationWithDue,
  FALLBACK_WHY,
  joinExplanation,
  type NoOneAbleCause,
  noDeadlineUntil,
  noOneAbleCause,
  pausedSentence,
  pausedWaiting,
  pendingOf,
  waitingOnPhrase,
  waitingOnShort,
  whoMayReassign,
} from "./evaluate/explain.ts";
export { askedBeforeEscalation, asks, evaluate, sentTo, withSummary } from "./evaluate/index.ts";
/** How an External Participant is named, and how their page credits a Member's file (2). */
export {
  addedByOrganization,
  disableConfirmation,
  noOneInvitedSentence,
  participantLabel,
  removeConfirmation,
  SOMEONE,
} from "./evaluate/names.ts";
export { dueAtOf, endOf } from "./evaluate/requirements.ts";
/** The sentence of each verification finding, by code (docs/process-definition.md, Verification). */
export { CHECKS_UNAVAILABLE, findings } from "./findings.ts";
export { formChanges } from "./form-changes.ts";
export * from "./history-sentence.ts";
export * from "./insights.ts";
export {
  type CalendarEventIn,
  type CaseNames,
  type EventMatch,
  eventsForCase,
  type PlatformState,
  platformStateAfter,
  renewalDue,
  subscriptionExpiry,
  type TeamsJoinLink,
  type TeamsLinkCloud,
  TRANSCRIPT_FIRST_ASK_MS,
  teamsJoinLink,
} from "./meeting-sources.ts";
export * from "./notices.ts";
export * from "./pages.ts";
export type { Assignment, ClosedReason } from "./projections.ts";
export { closedReason, storedStatus } from "./projections.ts";
export * from "./records.ts";
export * from "./references.ts";
export { caseChanged, intakeDiffers, refusals } from "./refusals.ts";
export { DEFAULT_REMINDERS, type Reminder, type Reminders, reminderTimes } from "./reminders.ts";
export { type Replayed, replay } from "./replay.ts";
export * from "./return-ask-sentences.ts";
export * from "./sign-up.ts";
export { type ExcludedAttendee, excludedSpeaker } from "./speaker-exclusion.ts";
export { fallbackAsked } from "./staffing.ts";
export type * from "./state.ts";
export { isPending, isWorkable, noOneCanAct } from "./status.ts";
/**
 * The one date format, number grouping, counted noun, list of names, and full stop after a typed reason the
 * product shows (the engine's sentences, the emailed notices, and the emailed page), and the one
 * canonical JSON. The one string order, by code unit, is `@ofrecord/schemas/order`'s.
 */
export {
  appliesToEveryCase,
  canonical,
  count,
  type DueDay,
  factSourceSentence,
  formatDate,
  formatDateTime,
  formatInstant,
  formatOffset,
  groupDigits,
  humanizeKey,
  joinNames,
  plainDue,
  stop,
  typeSourceSentence,
} from "./text.ts";
export { tryOut, tryOutSummary } from "./try-out.ts";
export { memberKey, startsWith, verify } from "./verify.ts";
export {
  PROVEN_AT,
  raisedFrom,
  risesToDecide,
  unavailableSentence,
} from "./verify-checks.ts";
export { requirementSpecOf };

/**
 * Each Requirement's explanation in its parts, by id, as `evaluate` joins them for `reader`, for a
 * page that shows a part on its own (quality service J-5). Kept off the evaluation, which every API
 * output carries.
 */
export function explanationsOf(
  state: CaseState,
  now: Date,
  reader?: string,
): Map<string, ExplanationParts> {
  const analysis = analyze(state, now);
  return new Map(
    [...analysis.requirements].map(([id, a]) => [id, explanationParts(a, analysis, state, reader)]),
  );
}

/** The desired Assignments for a Case as it stands; the service re-projects on Role grant changes. */
export function assignments(state: CaseState, now: Date): Assignment[] {
  return project(analyze(state, now));
}

/**
 * Every current Evidence item on a Case, which a decision cites in every channel (docs/api-surface
 * .md, `decide`): each item no later one supersedes, those bound toward no Requirement first, then
 * by Requirement in the Case's order, each group in the order the items were added. An External
 * Participant deciding `requirementId` cites the items toward it, which their page shows (2).
 */
export function decisionEvidenceIds(
  state: CaseState,
  by?: { actor: Pick<Actor, "id" | "kind">; requirementId: string },
): string[] {
  const s = ordered(state);
  const superseded = analyzeEvidence(s).superseded;
  const rank = new Map(requirementOrder(s).map((id, i) => [id, i + 1]));
  const rankOf = (id: string | undefined) => (id ? (rank.get(id) ?? rank.size + 1) : 0);
  const shown = by ? citableBy(by.actor, by.requirementId) : () => true;
  return s.evidence
    .filter((e) => !superseded.has(e.id) && shown(e))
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
  by?: Pick<Actor, "id" | "kind">,
  /** A new Document beside one it would replace, which the person chose (wave 7, EF-5). */
  asNew = false,
): DocumentTarget | Refusal {
  const s = ordered(state);
  const requirement = requirementSpecOf(s)(requirementId);
  if (!requirement) return refusals.unknownRequirement();
  const target = documentTarget(requirement, analyzeEvidence(s), s, type, by);
  if (!target) return refusals.typeNotNeeded(requirement.name, s.names.documentTypes[type]);
  return asNew && target.replaces ? (target.role ? { role: target.role } : {}) : target;
}

/**
 * Why the Actor may not add a file toward a Requirement, by `add-evidence`'s own check, so the
 * service refuses before it reads the file; null when they may. Given the file's type, a new item
 * on a Case already holding the most it may is refused too; one replacing another is taken.
 */
export function addFileRefusal(
  state: CaseState,
  requirementId: string,
  actor: Actor,
  now: Date,
  file?: { type: string; asNew?: boolean },
): Refusal | null {
  const analysis = analyze(state, now);
  const denied = addEvidenceDenied({ state, analysis, actor }, requirementId);
  if (denied || !file || !evidenceFull({ state, analysis })) return denied;
  const target = fileTarget(state, requirementId, file.type, actor, file.asNew);
  // A target refused is the command's to say, with its own reason.
  if ("code" in target || target.replaces) return null;
  return refusals.evidenceFull(EVIDENCE_PER_CASE_MAX);
}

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
export * from "./measures.ts";
export { coverageNote } from "./query-sentences.ts";
