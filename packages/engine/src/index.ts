/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

import type { ProcessDefinition } from "@ofrecord/schemas";
import { migrationPlan as plan } from "./commands/lifecycle.ts";
import { analyze } from "./evaluate/requirements.ts";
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
export { difference, noDifference } from "./difference.ts";
export { isPerson } from "./evaluate/actions.ts";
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
export type { Assignment, AssignmentChanges, CaseEvent, ClosedReason } from "./projections.ts";
export { assignmentChanges, events } from "./projections.ts";
export { refusals } from "./refusals.ts";
export type * from "./state.ts";
export * from "./status.ts";
/** The one date format the product shows: the engine's sentences, the emailed notices, and the emailed page. */
/** The one string order: by UTF-16 code unit, never by locale. */
export { byCodeUnit, formatDate, formatDateTime, formatInstant } from "./text.ts";
export { memberKey, verify, verifyRequirement } from "./verify.ts";

/** The desired Assignments for a Case as it stands; the service re-projects on Role grant changes. */
export function assignments(state: CaseState, now: Date): Assignment[] {
  return project(analyze(state, now), state);
}

/** What migrating a Case to `definition` would add, remove, tighten, and leave removed. */
export function migrationPlan(state: CaseState, definition: ProcessDefinition, now: Date) {
  return plan(state, analyze(state, now), definition);
}
