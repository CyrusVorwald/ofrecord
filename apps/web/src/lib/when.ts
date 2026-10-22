// A time a person types for a snooze or a reminder, as Linear's command input reads "in 2 minutes"
// (wave 7, review of p2-inbox; `linear/flows/triage-remind.md`). Pure and small: the reader's local
// time, `Date` setters for days and months so a daylight-saving change never shifts the hour, and
// no guess at anything it does not know.

/** What a typed time chose: when, and how its choice reads ("In 2 minutes", "Friday at 14:00"). */
export interface When {
  until: Date;
  label: string;
}

/** The latest a snooze or a reminder may come: a year on. */
export const latestWhen = (now: Date) => {
  const d = new Date(now);
  d.setFullYear(d.getFullYear() + 1);
  return d;
};

/** `d` moved by `n` months, the day held to the month's last ("31 Jan" and a month is 28 or 29 Feb). */
export function addMonths(d: Date, n: number): Date {
  const out = new Date(d);
  const day = out.getDate();
  out.setDate(1);
  out.setMonth(out.getMonth() + n);
  const last = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
  out.setDate(Math.min(day, last));
  return out;
}

const at = (base: Date, days: number, hours: number, minutes = 0) => {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  d.setHours(hours, minutes, 0, 0);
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
const two = (n: number) => String(n).padStart(2, "0");
const clock = (h: number, m: number) => `${two(h)}:${two(m)}`;

/** A weekday or a month by its full name or its first three letters or more; -1 for none. */
const named = (list: string[], word: string) =>
  word.length >= 3 ? list.findIndex((name) => name.startsWith(word)) : -1;

/** "9am", "9:30", "17:00", "5pm", "12am": hours and minutes; undefined for anything else. */
function timeOf(text: string): { h: number; m: number } | undefined {
  const found = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text);
  if (!found) return undefined;
  const [, hh, mm, half] = found;
  if (mm === undefined && half === undefined) return undefined;
  let h = Number(hh);
  const m = Number(mm ?? 0);
  if (m > 59) return undefined;
  if (half) {
    if (h < 1 || h > 12) return undefined;
    h = (h % 12) + (half === "pm" ? 12 : 0);
  } else if (h > 23) return undefined;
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
function relative(text: string, now: Date): When | undefined {
  const found = /^(?:in\s+)?(\d+)\s*([a-z]+)$/.exec(text);
  if (!found) return undefined;
  const n = Number(found[1]);
  const unit = UNITS.find(([pattern]) => pattern.test(found[2] ?? ""))?.[1];
  if (!unit || n < 1) return undefined;
  const until = new Date(now);
  if (unit === "minute") until.setTime(until.getTime() + n * 60_000);
  else if (unit === "hour") until.setTime(until.getTime() + n * 3_600_000);
  else if (unit === "day") until.setDate(until.getDate() + n);
  else if (unit === "week") until.setDate(until.getDate() + 7 * n);
  else return { until: addMonths(now, n), label: `In ${n} ${n === 1 ? "month" : "months"}` };
  return { until, label: `In ${n} ${n === 1 ? unit : `${unit}s`}` };
}

/** A day by a word, and the hour it means without a time. */
function dayOf(word: string, now: Date): { day: Date; hour: number; label: string } | undefined {
  if (word === "today") return { day: now, hour: 9, label: "Today" };
  if (word === "tonight") return { day: now, hour: 18, label: "Tonight" };
  if (word === "tomorrow" || word === "tmrw")
    return { day: at(now, 1, 0), hour: 9, label: "Tomorrow" };
  if (word === "next week") {
    const ahead = (8 - now.getDay()) % 7 || 7;
    return { day: at(now, ahead, 0), hour: 9, label: "Next week" };
  }
  if (word === "next month") return { day: addMonths(now, 1), hour: 9, label: "Next month" };
  const weekday = named(WEEKDAYS, word);
  if (weekday === -1) return undefined;
  // The next one strictly after today.
  const ahead = (weekday - now.getDay() + 7) % 7 || 7;
  return { day: at(now, ahead, 0), hour: 9, label: capital(WEEKDAYS[weekday] as string) };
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
  const time = rest === undefined ? { h: 9, m: 0 } : timeOf(rest);
  if (!time) return undefined;
  const make = (year: number) => new Date(year, month, day, time.h, time.m, 0, 0);
  let until = make(now.getFullYear());
  // A day the month does not have (31 Feb) rolls on; that is a guess, so refuse it.
  if (until.getMonth() !== month) return undefined;
  if (until <= now) until = make(now.getFullYear() + 1);
  const label = `${day} ${capital((MONTHS[month] as string).slice(0, 3))}${rest === undefined ? "" : ` at ${clock(time.h, time.m)}`}`;
  return { until, label };
}

/** A time alone, "5pm": today's, or tomorrow's once it has passed. */
function timeAlone(text: string, now: Date): When | undefined {
  const alone = timeOf(text);
  if (!alone) return undefined;
  const today = at(now, 0, alone.h, alone.m);
  return today > now
    ? { until: today, label: `Today at ${clock(alone.h, alone.m)}` }
    : { until: at(now, 1, alone.h, alone.m), label: `Tomorrow at ${clock(alone.h, alone.m)}` };
}

/** A day by a word, with a time or not: "tomorrow", "fri 14:00", "next week at 8am". */
function dayWithTime(text: string, now: Date): When | undefined {
  const found = /^(next week|next month|[a-z]+)(?:\s+(?:at\s+)?(.+))?$/.exec(text);
  if (!found) return undefined;
  const [, word = "", rest] = found;
  const day = dayOf(word, now);
  if (!day) return undefined;
  const time = rest === undefined ? { h: day.hour, m: 0 } : timeOf(rest);
  if (!time) return undefined;
  return {
    until: at(day.day, 0, time.h, time.m),
    label: rest === undefined ? day.label : `${day.label} at ${clock(time.h, time.m)}`,
  };
}

const parsed = (text: string, now: Date): When | undefined =>
  relative(text, now) ?? timeAlone(text, now) ?? dayWithTime(text, now) ?? dateOf(text, now);

/**
 * The time `text` names, from `now`: "in 2 minutes", "2h", "tomorrow", "fri 14:00", "next week",
 * "5pm", "23 Oct 9:30". Undefined for anything else, and for a time not after now or more than a
 * year on; it never guesses.
 */
export function parseWhen(text: string, now: Date): When | undefined {
  const typed = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!typed) return undefined;
  const found = parsed(typed, now);
  if (!found || found.until <= now || found.until > latestWhen(now)) return undefined;
  return found;
}
