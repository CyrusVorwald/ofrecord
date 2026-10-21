import type {
  CheckAnswer,
  Requirement,
  RequirementStatus,
  StageEvaluation,
} from "@ofrecord/schemas";
import type { AttributeTypeName, ChecksCeiling, caseStates } from "@ofrecord/schemas/lists";

// The little the client words itself: identifiers and instants, as the engine writes them.

/** A day as the engine writes one, in UTC like its sentences: "27 September 2026". */
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
export const formatDate = (instant: string): string => day.format(new Date(instant));
/** A day as a list's column says it, in UTC: "27 Sept". */
const shortDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
export const formatShortDate = (instant: string): string => shortDay.format(new Date(instant));
/** An instant with its offset, as the API reads one: its date part, then the rest. */
const instant = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
/** `value` when it is an instant the API would read, a day the calendar has among what it asks. */
export function readInstant(value: unknown): string | undefined {
  const [, y, m, d] = (typeof value === "string" && instant.exec(value)) || [];
  // Date.parse takes 30 February, which this day rolls into March.
  const day = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return day.getUTCDate() === Number(d) && !Number.isNaN(Date.parse(String(value)))
    ? String(value)
    : undefined;
}

/** Today as a UTC day, `YYYY-MM-DD`, the day a policy's versions are in force by. */
export const utcDay = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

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

/**
 * How long ago an instant was, in words, as a history line says it: "just now", "5 minutes ago",
 * "2 hours ago", "3 days ago", and from a week back its date, "27 September 2026".
 */
export function formatAgo(instant: string, now: Date = new Date()): string {
  const minutes = Math.floor((now.getTime() - new Date(instant).getTime()) / 60_000);
  const of = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return of(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return of(hours, "hour");
  const days = Math.floor(hours / 24);
  return days < 7 ? of(days, "day") : formatDate(instant);
}

/**
 * A share as a whole percent, "80%", never 0% or 100% unless exactly that ("under 1%", "over
 * 99%"); "None" where nothing was measured.
 */
export function formatShare(share: number | null): string {
  if (share === null) return "None";
  const percent = Math.round(share * 100);
  if (percent === 0 && share > 0) return "under 1%";
  return percent === 100 && share < 1 ? "over 99%" : `${percent}%`;
}
/** Hours to a tenth with their unit, as a list, "12.5 h and 40 h"; "None" where nothing was measured. */
export const formatHours = (...hours: (number | null)[]): string =>
  hours.includes(null)
    ? "None"
    : new Intl.ListFormat("en").format(hours.map((h) => `${Math.round((h ?? 0) * 10) / 10} h`));

/** A number of two digits, as a time's parts are written. */
export const two = (n: number) => String(n).padStart(2, "0");
/** "3 May 2026, 14:05 UTC": a day and the time to the minute, as the engine's `formatDateTime`. */
export const formatDateTime = (instant: string): string => {
  return `${formatDate(instant)}, ${formatTime(instant)}`;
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
export const kinds = Object.keys(kindLabels) as Requirement["kind"][];

export const requirementStatusLabels: Record<RequirementStatus, string> = {
  not_applicable: "Not applicable",
  blocked: "Blocked",
  open: "Open",
  satisfied: "Satisfied",
  waived: "Waived",
  vetoed: "Vetoed",
  needs_reconfirmation: "Needs reconfirmation",
  withdrawn: "No longer applies",
  ended: "Ended",
};

export const stageStatusLabels: Record<StageEvaluation["status"], string> = {
  not_entered: "Not started",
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

/** A check's setting, and the ceiling's Off beside them, as the editor and the settings name them. */
export const ceilingLabels: Record<ChecksCeiling, string> = {
  off: "Off",
  advise: "Advise",
  require: "Require",
  decide: "Decide",
};

export const answerTypeLabels: Record<CheckAnswer["type"], string> = {
  yes_no: "Yes or no",
  choice: "One of named choices",
  score: "A score",
  value: "A value in the text",
};

type ValueAnswer = Extract<CheckAnswer, { type: "value" }>;
export const valueKindLabels: Record<ValueAnswer["of"], string> = {
  number: "A number",
  amount: "An amount",
  date: "A date",
};

/** Each comparison as a test of when a requirement applies and a value check name it. */
export const comparisonLabels: Record<ValueAnswer["compare"]["op"], string> = {
  "=": "is",
  ">=": "is at least",
  ">": "is more than",
  "<=": "is at most",
  "<": "is less than",
};

/** An instant's time of day in UTC, "14:02 UTC", as a list grouped by day shows it under its day. */
export const formatTime = (instant: string): string => {
  const date = new Date(instant);
  return `${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
};

/** A UTC day as a list's group heading names it: "Today", "Yesterday", else its date. */
function dayHeading(instant: string, now: Date = new Date()): string {
  const day = instant.slice(0, 10);
  if (day === utcDay(now)) return "Today";
  if (day === utcDay(new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return formatDate(instant);
}

/** Items in their order, grouped by the UTC day of each one's instant, as Linear's history groups. */
export function byDay<T>(items: readonly T[], instantOf: (item: T) => string, now = new Date()) {
  const groups: { heading: string; items: T[] }[] = [];
  for (const item of items) {
    const heading = dayHeading(instantOf(item), now);
    const last = groups.at(-1);
    if (last?.heading === heading) last.items.push(item);
    else groups.push({ heading, items: [item] });
  }
  return groups;
}
