import type { Output } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { browserTimeZone } from "@/lib/notifications";

export type WorkingCalendar = NonNullable<Output<"get-organization-settings">["calendar"]>;
export type HolidaySet = WorkingCalendar["holidays"];
export type RemindersSetting = Output<"get-organization-settings">["reminders_default"];

/** The days of the week by their number, 0 Sunday to 6 Saturday, in the order a week is read. */
export const weekdays: [number, string][] = [
  [1, "Monday"],
  [2, "Tuesday"],
  [3, "Wednesday"],
  [4, "Thursday"],
  [5, "Friday"],
  [6, "Saturday"],
  [0, "Sunday"],
];
const nameOf = new Map(weekdays);
const order = weekdays.map(([n]) => n);

/** What each holiday set skips, as the calendar's sentence names it; none skips nothing. */
const holidayNames: Record<HolidaySet, string[]> = {
  us_federal: ["US federal holidays"],
  us_federal_dc: ["US federal holidays", "Inauguration Day"],
  none: [],
};

/** Each holiday set as the Holidays field offers it; Inauguration Day only where it is one. */
export const holidayOptions: [HolidaySet, string][] = [
  ["us_federal", "US federal holidays"],
  ["us_federal_dc", "US federal holidays and Inauguration Day (DC area)"],
  ["none", "None"],
];

/** "Monday to Friday" style joining of a list: "a", "a and b", "a, b, and c". */
const listWords = (names: string[]): string =>
  names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;

/** The closed days by date while there are three or fewer, else how many: "24 December 2026". */
function closedDaysWords(days: string[]): string[] {
  if (days.length === 0) return [];
  if (days.length > 3) return [`${days.length} closed days`];
  return [...days].sort().map((d) => formatDate(`${d}T00:00:00Z`));
}

/**
 * The working days as words: "Monday to Friday" for a run in the week's order, "every day" for
 * all seven, else a list, "Monday, Wednesday, and Friday".
 */
export function workingDaysWords(days: number[]): string {
  const sorted = order.filter((d) => days.includes(d));
  if (sorted.length === 7) return "every day";
  const first = order.indexOf(sorted[0] ?? 1);
  const run = sorted.every((d, i) => order.indexOf(d) === first + i);
  const names = sorted.map((d) => nameOf.get(d) ?? "");
  if (run && names.length > 2) return `${names[0]} to ${names.at(-1)}`;
  return listWords(names);
}

/**
 * "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays and 24
 * December 2026.", the holidays and the Organization's own closed days in one list.
 */
export function calendarSentence(c: WorkingCalendar): string {
  const skipped = [...holidayNames[c.holidays], ...closedDaysWords(c.closed_days)];
  const skips = skipped.length ? `skipping ${listWords(skipped)}` : "with no holidays";
  return `Deadlines count in ${c.time_zone}, ${workingDaysWords(c.working_days)}, ${skips}.`;
}

/**
 * The calendar an owner is asked to confirm, filled in already (docs/client-architecture.md,
 * Settings): the browser's time zone, Monday to Friday, and US federal holidays, as the owner
 * decided; another holiday set is a change away.
 */
export function suggestedCalendar(zone = browserTimeZone() ?? "UTC"): WorkingCalendar {
  return {
    time_zone: zone,
    working_days: [1, 2, 3, 4, 5],
    holidays: "us_federal",
    closed_days: [],
  };
}

/**
 * How many reminders an open Assignment was sent of the most it may be (docs/process-definition.md,
 * Reminders), "Reminded 2 of 5 times.", the cap kept visible as DocuSign keeps its count; null
 * before the first.
 */
export function remindedText(
  assignments: { reminders_sent: number; reminders_max: number }[],
): string | null {
  const sent = Math.max(0, ...assignments.map((a) => a.reminders_sent));
  if (sent === 0) return null;
  const max = Math.max(...assignments.map((a) => a.reminders_max));
  return `Reminded ${sent} of ${max} ${max === 1 ? "time" : "times"}.`;
}

const days = (n: number) => `${n} business ${n === 1 ? "day" : "days"}`;

/**
 * The default reminders in one sentence, as the engine says a Process's: "Reminders come first
 * after 1 business day, then every 2 business days, with a warning 1 business day before the
 * deadline, at most 5 to each assignment."
 */
export function remindersSentence(r: RemindersSetting): string {
  if (r.max === 0) return "No reminders are sent.";
  const parts = [
    `first after ${days(r.first_after_days)}`,
    `then every ${days(r.every_days)}`,
    ...(r.warn_before_days > 0
      ? [`with a warning ${days(r.warn_before_days)} before the deadline`]
      : []),
    `at most ${r.max} to each assignment`,
  ];
  return `Reminders come ${parts.join(", ")}.`;
}
