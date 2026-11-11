/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

export { attributeUses } from "./attribute-references.ts";
export { auditText } from "./audit-text.ts";
export * from "./brief.ts";
export { usFederalHolidays, type WorkingCalendar } from "./calendar.ts";
export { evaluateGate, type Matched as GateMatch } from "./capture-gate.ts";
export * from "./check-sentences.ts";
export { addFileRefusal } from "./commands/data.ts";
export { conditionRequirementsOf } from "./commands/decide.ts";
export type { CommandInput, HistoryEntry, Result } from "./commands/run.ts";
export { decideBlocker, historyCommand, preview, run, startCase } from "./commands/run.ts";
export { confirmationText } from "./confirmation.ts";
export * from "./context.ts";
export { addCalendar, DAY_MS, dayOf, parseDay } from "./dates.ts";
export { isSatisfying, normalize, offeredOutcomes } from "./definition.ts";
export {
  definitionChanges,
  definitionChangesByPart,
  restoredSentence,
  separationTurnedOff,
} from "./definition-changes.ts";
export { definitionSentences } from "./definition-sentences.ts";
export { consequence, difference } from "./difference.ts";
export {
  checkOutcome,
  commandAuthority,
  isPerson,
  mayRemind,
  permissions,
} from "./evaluate/actions.ts";
export { decisionEvidenceIds, evidenceStanding, fileTarget } from "./evaluate/case-evidence.ts";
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
  fileIdentity,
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
  explanationsOf,
  explanationWithDue,
  FALLBACK_WHY,
  joinExplanation,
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
export { endOf, requirementSpecOf } from "./evaluate/requirements.ts";
/** The sentence of each verification finding, by code (docs/process-definition.md, Verification). */
export { CHECKS_UNAVAILABLE, findings } from "./findings.ts";
export { formChanges } from "./form-changes.ts";
export * from "./history-sentence.ts";
export * from "./insights.ts";
export * from "./measures.ts";
export {
  eventsForCase,
  platformStateAfter,
  renewalDue,
  subscriptionExpiry,
  TRANSCRIPT_FIRST_ASK_MS,
  teamsJoinLink,
} from "./meeting-sources.ts";
export { activeStages } from "./milestones.ts";
export * from "./notices.ts";
export * from "./pages.ts";
export type { Assignment, ClosedReason } from "./projections.ts";
export { closedReason, desiredAssignments, storedStatus } from "./projections.ts";
export { coverageNote } from "./query-sentences.ts";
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
  factSourceSentence,
  formatDate,
  formatDateTime,
  formatInstant,
  formatOffset,
  groupDigits,
  humanizeKey,
  joinNames,
  plainDue,
  typeSourceSentence,
} from "./text.ts";
export { tryOut, tryOutSummary } from "./try-out.ts";
export { memberKey, startsWith, verify } from "./verify.ts";
export {
  modelInUse,
  PROVEN_AT,
  raisedFrom,
  risesToDecide,
  unavailableSentence,
} from "./verify-checks.ts";
