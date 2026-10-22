import type { RequirementStatus } from "@ofrecord/schemas";

/**
 * What each Requirement status means to the rest of the engine, stated once (docs/case-model.md,
 * Requirement status). `vetoed` (2) is neither held nor workable until an override or a reopen.
 */

/** Nothing remains to be done on it, so a dependency or a Milestone that waits for it is released. An absent Requirement holds. */
export const isHeld = (status: RequirementStatus | undefined): boolean =>
  status === undefined || status === "satisfied" || status === "waived" || isGone(status);

/** Not on the Case any more, or never was. */
export const isGone = (status: RequirementStatus): boolean =>
  status === "withdrawn" || status === "not_applicable";

/** Still to be worked, whether or not something blocks it. */
export const isWorkable = (status: RequirementStatus): boolean =>
  status === "open" || status === "blocked" || status === "needs_reconfirmation";

/** Neither to be worked nor satisfied: waived, vetoed, ended, or gone, so it will not be satisfied as asked. */
export const isDropped = (status: RequirementStatus): boolean =>
  !isWorkable(status) && status !== "satisfied";

/** Workable and not blocked: someone can act on it now. */
export const isPending = (status: RequirementStatus): boolean =>
  status === "open" || status === "needs_reconfirmation";

/** Decided, waived, or vetoed; a route holder may reopen it. */
export const isReopenable = (status: RequirementStatus): boolean =>
  status === "satisfied" || status === "waived" || status === "vetoed";

/** A Decision may be recorded: pending, or satisfied when more Decisions are wanted. */
export const isDecidable = (status: RequirementStatus): boolean =>
  isPending(status) || status === "satisfied";

/** On the Case and applicable to it. */
export const isActive = (a: { present: boolean; applies: boolean } | undefined): boolean =>
  a?.present === true && a.applies;

/**
 * Whether no one can act on a Requirement as the evaluation reads it (wave 7, CL-1): to be worked
 * now, and asking no one, a Party with no one invited included. The one verdict the case list's
 * mark, filter, View and count, the Requirements list, and the notice to who manages assignments
 * read, stored with the Case Requirement whenever the evaluation is written.
 */
export const noOneCanAct = (r: {
  status: RequirementStatus;
  waitingOn: readonly string[];
}): boolean => isPending(r.status) && r.waitingOn.length === 0;
