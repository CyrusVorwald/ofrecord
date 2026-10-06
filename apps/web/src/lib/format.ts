import type { Requirement, RequirementStatus, StageEvaluation } from "@ofrecord/schemas";
import type { AttributeTypeName, caseStates } from "@ofrecord/schemas/lists";

// The little the client words itself: identifiers and instants, as the engine writes them.

/** A day as the engine writes one, in UTC like its sentences: "27 September 2026". */
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
export const formatDate = (instant: string): string => day.format(new Date(instant));
/** Today as a UTC day, `YYYY-MM-DD`, the day a policy's versions are in force by. */
export const utcDay = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

/** Written out, since ICU words some months differently: "Sept" or "Sep". */
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** A list's day: "3 May", with its year when that is not this one, in UTC. */
export const formatShortDate = (instant: string, now: Date = new Date()): string => {
  const date = new Date(instant);
  const year = date.getUTCFullYear();
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]}${year === now.getUTCFullYear() ? "" : ` ${year}`}`;
};

/** How long ago an instant was, as a list's right edge says it: "now", "5m", "2h", "3d", "4mo", "2y". */
export function formatAge(instant: string, now: Date = new Date()): string {
  const minutes = Math.floor((now.getTime() - new Date(instant).getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  if (days < 365) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

const two = (n: number) => String(n).padStart(2, "0");
/** "3 May 2026, 14:05 UTC": a day and the time to the minute, as the engine's `formatDateTime`. */
export const formatDateTime = (instant: string): string => {
  const date = new Date(instant);
  return `${formatDate(instant)}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
};
/** "3 May 2026, 14:05:07 UTC": to the second, as the engine's `formatInstant`. */
export const formatInstant = (instant: string): string =>
  formatDateTime(instant).replace(" UTC", `:${two(new Date(instant).getUTCSeconds())} UTC`);

export const caseStateLabels: Record<(typeof caseStates)[number], string> = {
  active: "Active",
  approved: "Approved",
  closed: "Closed",
  rejected: "Rejected",
};

export const kindLabels: Record<Requirement["kind"], string> = {
  review: "Review",
  approval: "Approval",
  submission: "Submission",
  acknowledgement: "Acknowledgement",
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
  ended: "Ended",
};

export const stageStatusLabels: Record<StageEvaluation["status"], string> = {
  not_entered: "Not active",
  active: "Active",
  complete: "Complete",
  ended: "Ended",
};

/** Each attribute type as the type picker and an attribute's row name it. */
export const attributeTypeLabels: Record<AttributeTypeName, string> = {
  text: "Text",
  email: "Email",
  phone: "Phone",
  number: "Number",
  rating: "Rating",
  currency: "Currency",
  date: "Date",
  timestamp: "Date and time",
  checkbox: "Yes or no",
  select: "Choice",
  multi_select: "Choices",
  location: "Address",
  record_reference: "Record",
  actor_reference: "Person",
};
