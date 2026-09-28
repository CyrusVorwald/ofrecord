import type { FinalState, RequirementStatus, StageEvaluation } from "@ofrecord/schemas";

// The little the client words itself: identifiers and instants, as the engine writes them.

/** A day as the engine writes one, in UTC like its sentences: "27 September 2026". */
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
export const formatDate = (instant: string): string => day.format(new Date(instant));

/** "3 May 2026, 14:05 UTC": a day and the time to the minute, as the engine writes an instant. */
export const formatDateTime = (instant: string): string => {
  const date = new Date(instant);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${formatDate(instant)}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
};

export const caseStateLabels: Record<FinalState | "active", string> = {
  active: "Active",
  approved: "Approved",
  closed: "Closed",
  rejected: "Rejected",
};

export const requirementStatusLabels: Record<RequirementStatus, string> = {
  not_applicable: "Not applicable",
  blocked: "Blocked",
  open: "Open",
  satisfied: "Satisfied",
  waived: "Waived",
  vetoed: "Vetoed",
  needs_reconfirmation: "Needs reconfirmation",
  withdrawn: "Withdrawn",
};

export const stageStatusLabels: Record<StageEvaluation["status"], string> = {
  not_entered: "Not started",
  active: "Active",
  complete: "Complete",
};
