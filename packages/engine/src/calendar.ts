import { localTime, wallTime } from "@ofrecord/schemas/wall-time";

export { localTime };

import { DAY_MS } from "./dates.ts";

/**
 * An Organization's working calendar (docs/process-definition.md, Deadlines): the time zone its
 * days are counted in, its working days of the week (0 Sunday to 6 Saturday), the holidays it
 * skips, and its own closed days. A Case with none counts in UTC, every day a working day, with no holidays.
 */
export interface WorkingCalendar {
  timeZone: string;
  workingDays: number[];
  /** `us_federal_dc` adds Inauguration Day, a holiday for the Washington, DC, area alone. */
  holidays: "us_federal" | "us_federal_dc" | "none";
  /**
   * The Organization's own closed days besides, as Jira, Zendesk, and Freshservice list them: an
   * executive order's extra day off, a weather closure; dates, `2026-12-24`. Absent when none.
   */
  closedDays?: string[] | undefined;
}

/** UTC, every day a working day, no holidays: the calendar of an Organization that has set none. */
export const ALWAYS: WorkingCalendar = {
  timeZone: "UTC",
  workingDays: [0, 1, 2, 3, 4, 5, 6],
  holidays: "none",
};

/** Whether two calendars count the same days in the same zone; null is UTC, every day. */
export function sameCalendar(a: WorkingCalendar | null, b: WorkingCalendar | null): boolean {
  if (!a || !b) return a === b;
  const days = (c: WorkingCalendar) => [...new Set(c.workingDays)].sort().join();
  const closed = (c: WorkingCalendar) => [...new Set(c.closedDays ?? [])].sort().join();
  return (
    a.timeZone === b.timeZone &&
    a.holidays === b.holidays &&
    days(a) === days(b) &&
    closed(a) === closed(b)
  );
}

/** A day as the engine holds one: midnight UTC of its date. */
const utcDay = (year: number, month: number, date: number) => new Date(Date.UTC(year, month, date));
const key = (day: Date) => day.toISOString().slice(0, 10);
const plusDays = (day: Date, n: number) => new Date(day.getTime() + n * DAY_MS);

/** The `nth` `weekday` (0 Sunday) of a month, or with `nth` -1 its last. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): Date {
  if (nth < 0) {
    const last = utcDay(year, month + 1, 0);
    return plusDays(last, -((last.getUTCDay() - weekday + 7) % 7));
  }
  const first = utcDay(year, month, 1);
  return plusDays(first, ((weekday - first.getUTCDay() + 7) % 7) + (nth - 1) * 7);
}

/**
 * A fixed-date holiday's observed day under 5 U.S.C. 6103(b) and Executive Order 11582: one on a
 * Saturday is observed the Friday before, one on a Sunday the Monday after.
 */
function observed(day: Date): Date {
  const weekday = day.getUTCDay();
  if (weekday === 6) return plusDays(day, -1);
  if (weekday === 0) return plusDays(day, 1);
  return day;
}

/** The first year Juneteenth was a legal public holiday (Public Law 117-17, 17 June 2021). */
const JUNETEENTH_FROM = 2021;

/**
 * The eleven legal public holidays of 5 U.S.C. 6103(a) whose observed day, the day federal offices
 * close and the one 2 CFR 200.512 passes over (owner decided 2026-10-11), falls in `year`, by rule,
 * so no list is kept and no service is called: New Year's Day (observed on 31 December of the year
 * before when 1 January is a Saturday), Birthday of Martin Luther King, Jr., Washington's Birthday,
 * Memorial Day, Juneteenth (from 2021, the year it became one), Independence Day, Labor Day,
 * Columbus Day, Veterans Day, Thanksgiving Day, and Christmas Day.
 */
export function usFederalHolidays(year: number): string[] {
  const days = [
    observed(utcDay(year, 0, 1)),
    nthWeekday(year, 0, 1, 3),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 4, 1, -1),
    // Juneteenth National Independence Day, a legal public holiday from 17 June 2021.
    ...(year >= JUNETEENTH_FROM ? [observed(utcDay(year, 5, 19))] : []),
    observed(utcDay(year, 6, 4)),
    nthWeekday(year, 8, 1, 1),
    nthWeekday(year, 9, 1, 2),
    observed(utcDay(year, 10, 11)),
    nthWeekday(year, 10, 4, 4),
    observed(utcDay(year, 11, 25)),
    // Next year's New Year's Day, observed on 31 December when it falls on a Saturday.
    observed(utcDay(year + 1, 0, 1)),
  ];
  return days.filter((d) => d.getUTCFullYear() === year).map(key);
}

/**
 * Inauguration Day, under 5 U.S.C. 6103(c) a holiday for federal staff in the Washington, DC, area
 * alone, as OPM lists it: 20 January in each year after a presidential election (1965, then every
 * fourth year), the Monday after when it falls on a Sunday, and no day in lieu when it falls on a
 * Saturday. On Martin Luther King, Jr.'s birthday it adds no day.
 */
export function inaugurationDay(year: number): string | undefined {
  if (year < 1965 || (year - 1965) % 4 !== 0) return undefined;
  const day = utcDay(year, 0, 20);
  if (day.getUTCDay() === 6) return undefined;
  return key(day.getUTCDay() === 0 ? plusDays(day, 1) : day);
}

/** The holidays of a set in a year: `us_federal`'s eleven, with Inauguration Day for `us_federal_dc`. */
const holidaysOf = (set: WorkingCalendar["holidays"], year: number): string[] => {
  if (set === "none") return [];
  const federal = usFederalHolidays(year);
  const inauguration = set === "us_federal_dc" ? inaugurationDay(year) : undefined;
  return inauguration ? [...federal, inauguration] : federal;
};

const holidayYears = new Map<string, Set<string>>();
const isHoliday = (day: Date, calendar: WorkingCalendar): boolean => {
  if (calendar.closedDays?.includes(key(day))) return true;
  const year = `${calendar.holidays}:${day.getUTCFullYear()}`;
  let set = holidayYears.get(year);
  if (!set) {
    set = new Set(holidaysOf(calendar.holidays, day.getUTCFullYear()));
    holidayYears.set(year, set);
  }
  return set.has(key(day));
};

/** Whether a day is one the calendar works: a working day of the week and not a holiday. */
const isWorkingDay = (day: Date, calendar: WorkingCalendar): boolean =>
  // A calendar that works no day of the week counts every day, so no deadline runs forever.
  (calendar.workingDays.length === 0 || calendar.workingDays.includes(day.getUTCDay())) &&
  !isHoliday(day, calendar);

/** `day` when the calendar works it, else the next day it does (2 CFR 200.512(a)(1)). */
export function nextWorkingDay(day: Date, calendar: WorkingCalendar): Date {
  let d = day;
  // Every year has working days, so a year and a week of days always reaches one.
  for (let n = 0; n < 380 && !isWorkingDay(d, calendar); n++) d = plusDays(d, 1);
  return d;
}

/** The `n`th working day after `day`, which itself does not count. */
export function addWorkingDays(day: Date, n: number, calendar: WorkingCalendar): Date {
  let d = day;
  for (let left = n; left > 0; left--) d = nextWorkingDay(plusDays(d, 1), calendar);
  return d;
}

/**
 * How many whole working days the time from `from` to `to` covers, in the calendar's zone: the
 * working days' hours it spans, each working day 24 of them and a day off none, rounded to the
 * nearest whole day, so 14 hours of a working day count one and two minutes over midnight none.
 */
export function workingDaysHeld(from: Date, to: Date, calendar: WorkingCalendar): number {
  if (to.getTime() <= from.getTime()) return 0;
  const zone = calendar.timeZone;
  let ms = 0;
  for (
    let d = localDay(from, zone);
    d.getTime() <= localDay(to, zone).getTime();
    d = plusDays(d, 1)
  ) {
    if (!isWorkingDay(d, calendar)) continue;
    const start = Math.max(localTime(d, 0, zone).getTime(), from.getTime());
    const end = Math.min(localTime(plusDays(d, 1), 0, zone).getTime(), to.getTime());
    if (end > start) ms += end - start;
  }
  return Math.round(ms / DAY_MS);
}

/** The `n`th working day before `day`, which itself does not count. */
export function subtractWorkingDays(day: Date, n: number, calendar: WorkingCalendar): Date {
  let d = day;
  for (let left = n; left > 0; left--) {
    d = plusDays(d, -1);
    for (let k = 0; k < 380 && !isWorkingDay(d, calendar); k++) d = plusDays(d, -1);
  }
  return d;
}

/** The day `instant` falls on in `timeZone`, at midnight UTC. */
export const localDay = (instant: Date, timeZone: string): Date =>
  new Date(Math.floor(wallTime(instant, timeZone) / DAY_MS) * DAY_MS);

/** The local midnight that ends `day` in the calendar's zone: when a deadline on that day passes. */
export const endOfDay = (day: Date, calendar: WorkingCalendar): Date =>
  localTime(plusDays(day, 1), 0, calendar.timeZone);
