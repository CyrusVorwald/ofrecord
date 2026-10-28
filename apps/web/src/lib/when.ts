// A time a person types for a snooze or a reminder, as Linear's command input reads "in 2 minutes"
// (wave 7, review of p2-inbox; `linear/flows/triage-remind.md`). Pure and small: worked out on the
// wall clock of the zone times are shown in, held as a Date whose UTC fields read it (`wallOf`), so
// neither that zone's nor the device's daylight-saving change ever shifts the hour (review R3-S1);
// and no guess at anything it does not know.

import { clockWords, instantOfWall, pinnedZone, readerFormat, wallOf } from "./format";

/** What a typed time chose: when, and how its choice reads ("In 2 minutes", "Friday at 14:00"). */
export interface When {
  until: Date;
  label: string;
}

/** The latest a snooze or a reminder may come: a year on. */
export const latestWhen = (now: Date) => {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
};

/** `d` moved by `n` months, the day held to the month's last ("31 Jan" and a month is 28 or 29 Feb). */
export function addMonths(d: Date, n: number): Date {
  const out = new Date(d);
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + n);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

const at = (base: Date, days: number, hours: number, minutes = 0) => {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hours, minutes, 0, 0);
  return d;
};

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** A time of day as the reader reads times, "09:00" or "9:00 am" (their time format, wave 7 D-14). */
const clock = (h: number, m: number) => clockWords(h, m);

/** A weekday or a month by its full name or its first three letters or more; -1 for none. */
const named = (list: string[], word: string) =>
  word.length >= 3 ? list.findIndex((name) => name.startsWith(word)) : -1;

/** An hour said alone after "at": a working hour, "at 9" 09:00, "at 3" 15:00. */
function bareHour(hh: string | undefined): { h: number; m: number } | undefined {
  const h = Number(hh);
  if (h < 1 || h > 23) return undefined;
  return { h: h <= 6 ? h + 12 : h, m: 0 };
}

/** An hour on a 12-hour clock, "5" with "pm": its 24-hour hour; undefined past 12. */
const halfHour = (h: number, half: string) =>
  h < 1 || h > 12 ? undefined : (h % 12) + (half === "pm" ? 12 : 0);

/**
 * "9am", "9:30", "17:00", "5pm", "12am", "noon": hours and minutes; undefined for anything else.
 * After "at" (`bare`), an hour alone is a working hour: "at 9" is 09:00, "at 3" 15:00, as a person
 * means it, from 7 in the morning to 6 in the evening.
 */
function timeOf(
  text: string,
  bare = false,
): { h: number; m: number; either?: boolean } | undefined {
  if (text === "noon" || text === "midday") return { h: 12, m: 0 };
  const found = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text);
  if (!found) return undefined;
  const [, hh, mm, half] = found;
  if (mm === undefined && half === undefined) return bare ? bareHour(hh) : undefined;
  const m = Number(mm ?? 0);
  const h = half ? halfHour(Number(hh), half) : Number(hh);
  if (h === undefined || h > 23 || m > 59) return undefined;
  // A 12-hour reader's "2:30" names either half of the day (review S11): a working hour where a
  // day is named, as "at 2" is; alone, the next of the two (`timeAlone`).
  if (!half && readerFormat() === "12h" && h >= 1 && h <= 12)
    return { ...(bareHour(String(h)) ?? { h }), m, either: true };
  return { h, m };
}

const UNITS: [RegExp, "minute" | "hour" | "day" | "week" | "month"][] = [
  [/^(m|min|mins|minute|minutes)$/, "minute"],
  [/^(h|hr|hrs|hour|hours)$/, "hour"],
  [/^(d|day|days)$/, "day"],
  [/^(w|wk|wks|week|weeks)$/, "week"],
  [/^(month|months)$/, "month"],
];

/** "in 2 minutes", "2h", "30m", "in 3 days": from now. */
function relative(text: string, now: Date): (When & { elapsed?: number }) | undefined {
  const found = /^(?:in\s+)?(\d+)\s*([a-z]+)$/.exec(text);
  if (!found) return undefined;
  const n = Number(found[1]);
  const unit = UNITS.find(([pattern]) => pattern.test(found[2] ?? ""))?.[1];
  if (!unit || n < 1) return undefined;
  const until = new Date(now);
  // Minutes and hours are time that passes, whatever the clock says: counted on the instant.
  if (unit === "minute" || unit === "hour") {
    const ms = n * (unit === "minute" ? 60_000 : 3_600_000);
    return {
      until: new Date(now.getTime() + ms),
      label: `In ${n} ${n === 1 ? unit : `${unit}s`}`,
      elapsed: ms,
    };
  }
  if (unit === "day") until.setUTCDate(until.getUTCDate() + n);
  else if (unit === "week") until.setUTCDate(until.getUTCDate() + 7 * n);
  else return { until: addMonths(now, n), label: `In ${n} ${n === 1 ? "month" : "months"}` };
  return { until, label: `In ${n} ${n === 1 ? unit : `${unit}s`}` };
}

/** Days named by a word of their own: the day from now, its hour without a time, its label. */
const DAY_WORDS = new Map<string, [number, number, string]>([
  ["today", [0, 9, "Today"]],
  ["tonight", [0, 18, "Tonight"]],
  ["tomorrow", [1, 9, "Tomorrow"]],
  ["tmrw", [1, 9, "Tomorrow"]],
  ["this morning", [0, 9, "This morning"]],
  ["this afternoon", [0, 14, "This afternoon"]],
  ["this evening", [0, 18, "This evening"]],
]);

/** Days to the coming Monday, never today. */
const toMonday = (now: Date) => (8 - now.getUTCDay()) % 7 || 7;

/** A weekday by its name, "friday", or "next friday": that day of next week, Monday to Sunday. */
function weekdayOf(
  word: string,
  now: Date,
): { day: Date; hour: number; label: string } | undefined {
  const next = word.startsWith("next ");
  const weekday = named(WEEKDAYS, next ? word.slice(5) : word);
  if (weekday === -1) return undefined;
  const name = capital(WEEKDAYS[weekday] as string);
  // Plain, the next one strictly after today; with "next", in the week after this one.
  const ahead = next
    ? toMonday(now) + ((weekday + 6) % 7)
    : (weekday - now.getUTCDay() + 7) % 7 || 7;
  return { day: at(now, ahead, 0), hour: 9, label: next ? `Next ${name}` : name };
}

/** A day by a word, and the hour it means without a time. */
function dayOf(word: string, now: Date): { day: Date; hour: number; label: string } | undefined {
  const fixed = DAY_WORDS.get(word);
  if (fixed) return { day: at(now, fixed[0], 0), hour: fixed[1], label: fixed[2] };
  if (word === "next week") return { day: at(now, toMonday(now), 0), hour: 9, label: "Next week" };
  if (word === "next month") return { day: addMonths(now, 1), hour: 9, label: "Next month" };
  return weekdayOf(word, now);
}

/** "23 Oct", "Oct 23", with a time or not: this year's, or next year's once it has passed. */
function dateOf(text: string, now: Date): When | undefined {
  const found =
    /^(\d{1,2})\s+([a-z]+)(?:\s+(?:at\s+)?(.+))?$/.exec(text) ??
    /^([a-z]+)\s+(\d{1,2})(?:\s+(?:at\s+)?(.+))?$/.exec(text);
  if (!found) return undefined;
  const [, a = "", b = "", rest] = found;
  const [dayText, monthWord] = /^\d/.test(a) ? [a, b] : [b, a];
  const month = named(MONTHS, monthWord);
  const day = Number(dayText);
  if (month === -1) return undefined;
  const time = rest === undefined ? { h: 9, m: 0 } : timeOf(rest.replace(/^at\s+/, ""), true);
  if (!time) return undefined;
  const make = (year: number) => new Date(Date.UTC(year, month, day, time.h, time.m, 0, 0));
  let until = make(now.getUTCFullYear());
  // A day the month does not have (31 Feb) rolls on; that is a guess, so refuse it.
  if (until.getUTCMonth() !== month) return undefined;
  if (until <= now) until = make(now.getUTCFullYear() + 1);
  const label = `${day} ${capital((MONTHS[month] as string).slice(0, 3))}${rest === undefined ? "" : ` at ${clock(time.h, time.m)}`}`;
  return { until, label };
}

/**
 * The end of a working day or week: "eod" and "end of day" are 17:00 today, or tomorrow once
 * past; "end of week" Friday at 17:00, "end of next week" the Friday after; once the week's
 * working days are over, both are the coming Friday.
 */
function endOf(text: string, now: Date): When | undefined {
  if (text === "eod" || text === "end of day" || text === "end of the day") {
    const today = at(now, 0, 17);
    return today > now
      ? { until: today, label: "End of day" }
      : { until: at(now, 1, 17), label: "End of tomorrow" };
  }
  const week = /^end of (this |the |next )?week$/.exec(text);
  if (!week) return undefined;
  const friday = at(now, (5 - now.getUTCDay() + 7) % 7, 17);
  // Once this week's working days are over (Friday after 17:00, or a weekend), the coming Friday
  // is next week's end, whichever was asked (review N8).
  const over = friday <= now || now.getUTCDay() === 6 || now.getUTCDay() === 0;
  if (over) return { until: friday <= now ? at(now, 7, 17) : friday, label: "End of next week" };
  return week[1] === "next "
    ? { until: at(now, ((5 - now.getUTCDay() + 7) % 7) + 7, 17), label: "End of next week" }
    : { until: friday, label: "End of this week" };
}

/** A time alone, "5pm", "at 9", "noon": today's, or tomorrow's once it has passed. */
function timeAlone(text: string, now: Date): When | undefined {
  const bare = /^at\s+(.+)$/.exec(text);
  const alone = timeOf(bare?.[1] ?? text, bare !== null);
  if (!alone) return undefined;
  if (alone.either) {
    // The next of its two times, today's or tomorrow's.
    const morning = alone.h % 12;
    const next = [0, 1]
      .flatMap((days) => [at(now, days, morning, alone.m), at(now, days, morning + 12, alone.m)])
      .find((d) => d > now) as Date;
    const label = clock(next.getUTCHours(), next.getUTCMinutes());
    return next.getUTCDate() === now.getUTCDate()
      ? { until: next, label: `Today at ${label}` }
      : { until: next, label: `Tomorrow at ${label}` };
  }
  const today = at(now, 0, alone.h, alone.m);
  return today > now
    ? { until: today, label: `Today at ${clock(alone.h, alone.m)}` }
    : { until: at(now, 1, alone.h, alone.m), label: `Tomorrow at ${clock(alone.h, alone.m)}` };
}

/** A day by a word, with a time or not: "tomorrow", "fri 14:00", "next week at 8am". */
function dayWithTime(text: string, now: Date): When | undefined {
  const found =
    /^(next week|next month|next [a-z]+|this afternoon|this evening|this morning|[a-z]+)(?:\s+(at\s+)?(.+))?$/.exec(
      text,
    );
  if (!found) return undefined;
  const [, word = "", said, rest] = found;
  const day = dayOf(word, now);
  if (!day) return undefined;
  const time = rest === undefined ? { h: day.hour, m: 0 } : timeOf(rest, said !== undefined);
  if (!time) return undefined;
  return {
    until: at(day.day, 0, time.h, time.m),
    label: rest === undefined ? day.label : `${day.label} at ${clock(time.h, time.m)}`,
  };
}

const parsed = (text: string, now: Date): (When & { elapsed?: number }) | undefined =>
  relative(text, now) ??
  endOf(text, now) ??
  timeAlone(text, now) ??
  dayWithTime(text, now) ??
  dateOf(text, now);

/**
 * The time `text` names, from `now`: "in 2 minutes", "2h", "tomorrow", "fri 14:00", "next week",
 * "5pm", "23 Oct 9:30". Undefined for anything else, and for a time not after now or more than a
 * year on; it never guesses.
 */
export function parseWhen(
  text: string,
  now: Date,
  zone: string | null = pinnedZone(),
): When | undefined {
  const typed = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!typed) return undefined;
  // Worked out on the wall clock of the zone every time is shown in, then read back (review S6).
  const wall = wallOf(now, zone);
  const found = parsed(typed, wall);
  if (!found || found.until <= wall || found.until > latestWhen(wall)) return undefined;
  const { elapsed, ...chosen } = found;
  if (elapsed !== undefined) return { ...chosen, until: new Date(now.getTime() + elapsed) };
  return { ...chosen, until: instantOfWall(found.until, zone) };
}
