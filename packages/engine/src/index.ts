/** Pure engine. No I/O. See docs/case-model.md and docs/process-definition.md. */

import type { ProcessDefinition } from "@ofrecord/schemas";
import { migrationPlan as plan } from "./commands/lifecycle.ts";
import { normalize } from "./definition.ts";
import { analyzeCase } from "./evaluate/requirements.ts";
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
export { emptyEvaluation, preview, run, startCase, targetsJudgement } from "./commands/run.ts";
export type { Normalized, NormalizedRequirement } from "./definition.ts";
export { defaultOutcomes, normalize, normalizeRequirement } from "./definition.ts";
export { difference, noDifference } from "./difference.ts";
export { evaluate } from "./evaluate/index.ts";
export { policiesInForce } from "./evaluate/policies.ts";
export { storedStatus } from "./evaluate/requirements.ts";
export {
  type HistoryNames,
  type HistorySentenceEntry,
  historySentence,
  historyStateSentence,
} from "./history-sentence.ts";
export type { Assignment, AssignmentChanges, CaseEvent, ClosedReason } from "./projections.ts";
export { assignmentChanges, events } from "./projections.ts";
export { refusals } from "./refusals.ts";
export type * from "./state.ts";
export * from "./status.ts";
/** The one date format the product shows: the engine's sentences, the emailed notices, and the emailed page. */
export { formatDate, formatDateTime, formatInstant } from "./text.ts";
export { verify, verifyRequirement } from "./verify.ts";

/** The desired Assignments for a Case as it stands; the service re-projects on Role grant changes. */
export function assignments(state: CaseState, now: Date): Assignment[] {
  return project(analyzeCase(state, now, normalize(state.definition)), state);
}

/** What migrating a Case to `definition` would add, remove, tighten, and leave removed. */
export function migrationPlan(state: CaseState, definition: ProcessDefinition, now: Date) {
  return plan(state, analyzeCase(state, now, normalize(state.definition)), definition);
}
