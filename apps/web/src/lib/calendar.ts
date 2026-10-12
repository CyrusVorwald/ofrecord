import type { Output } from "@/lib/api";
import { browserTimeZone } from "@/lib/notifications";

export type WorkingCalendar = NonNullable<Output<"get-organization-settings">["calendar"]>;
export type HolidaySet = WorkingCalendar["holidays"];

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

export const holidayLabels: Record<HolidaySet, string> = {
  us_federal: "US federal holidays",
  none: "no holidays",
};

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
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays." */
export const calendarSentence = (c: WorkingCalendar): string =>
  `Deadlines count in ${c.time_zone}, ${workingDaysWords(c.working_days)}, ${
    c.holidays === "none" ? "with no holidays" : `skipping ${holidayLabels[c.holidays]}`
  }.`;

/**
 * The calendar an owner is asked to confirm, filled in already (docs/client-architecture.md,
 * Settings): the browser's time zone, Monday to Friday, and US federal holidays, as the owner
 * decided; another holiday set is a change away.
 */
export function suggestedCalendar(zone = browserTimeZone() ?? "UTC"): WorkingCalendar {
  return { time_zone: zone, working_days: [1, 2, 3, 4, 5], holidays: "us_federal" };
}
