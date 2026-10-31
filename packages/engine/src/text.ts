import type { Applicability, Test, UnaryTest, UnaryTests } from "@ofrecord/schemas";
import { clockText } from "@ofrecord/schemas/clock";
import { wallTime } from "@ofrecord/schemas/wall-time";
import { addCalendar, isDateLiteral, parseDay } from "./dates.ts";

/**
 * Compares strings by UTF-16 code unit: the one order for every tie-break and sorted list, which
 * never depends on a locale.
 */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Canonical JSON (RFC 8785: members in code-unit order, numbers as ECMAScript prints them), laid out
 * as JSON.stringify lays it out with `indent` spaces: equal values have equal text, which a hash, a
 * comparison, and the Audit package rely on. A round trip through JSON first applies `toJSON` and
 * drops what JSON drops; the members are then written by hand, since an object cannot hold their
 * order itself: it puts integer-like keys first. A value JSON cannot hold, such as `undefined`, throws.
 */
export function canonical(value: unknown, indent = 0): string {
  const write = (json: unknown, pad: string): string => {
    if (json === null || typeof json !== "object") return JSON.stringify(json);
    const inner = pad + " ".repeat(indent);
    const items = Array.isArray(json)
      ? json.map((x) => write(x, inner))
      : Object.keys(json)
          .sort(byCodeUnit)
          .map(
            (k) => `${JSON.stringify(k)}:${indent ? " " : ""}${write(Reflect.get(json, k), inner)}`,
          );
    const [open, close] = Array.isArray(json) ? "[]" : "{}";
    if (items.length === 0) return `${open}${close}`;
    const line = indent ? "\n" : "";
    return `${open}${line}${inner}${items.join(`,${line}${inner}`)}${line}${pad}${close}`;
  };
  const plain = JSON.stringify(value);
  if (plain === undefined) throw new TypeError("canonical: JSON cannot hold this value");
  return write(JSON.parse(plain), "");
}

export function joinNames(names: string[], conjunction = "and"): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0] as string;
  if (names.length === 2) return `${names[0]} ${conjunction} ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, ${conjunction} ${names[names.length - 1]}`;
}

/** "1 case", "12,355 cases": a whole number grouped as `groupDigits` groups it, and its noun. */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${groupDigits(String(n))} ${n === 1 ? singular : plural}`;
}

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * An instant as the wall clock of `timeZone` reads it, as if it were UTC; UTC itself, or no zone,
 * leaves it as it is (wave 7, CMP-3).
 */
const inZone = (date: Date, timeZone?: string): Date =>
  timeZone && timeZone !== "UTC" ? new Date(wallTime(date, timeZone)) : date;

/**
 * "3 May 2026", without locale dependence: the day in UTC, or in `timeZone`, the case calendar's,
 * which its deadlines are counted in, so a sentence and the row's deadline name the same day.
 */
export function formatDate(date: Date, timeZone?: string): string {
  const d = inZone(date, timeZone);
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * "3 May 2026, 14:05 UTC": the date, then the time, seconds dropped, in UTC or in `timeZone` with
 * its short name, "3 May 2026, 10:05 EDT"; on the reader's clock when `format` is given, "2:05 pm".
 */
export function formatDateTime(
  date: Date,
  timeZone?: string,
  format: "24h" | "12h" = "24h",
): string {
  const d = inZone(date, timeZone);
  return `${formatDate(date, timeZone)}, ${clockText(d.getUTCHours(), d.getUTCMinutes(), format)} ${zoneName(date, timeZone)}`;
}

/** A zone's short name at an instant, "EDT", or "UTC" with none, as the United States writes it. */
function zoneName(date: Date, timeZone?: string): string {
  if (!timeZone || timeZone === "UTC") return "UTC";
  return (
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? timeZone
  );
}

/**
 * "3 May 2026, 14:05:07 UTC": the date, then the 24-hour time in UTC to the second, for an instant
 * a reader may need to match exactly, such as an Audit package's `as_of` and its timeline.
 */
export function formatInstant(date: Date): string {
  return `${formatDate(date)}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} UTC`;
}

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY = 86_400_000;

/** A deadline as a reader outside the case page needs it: its day, from `dueOn` or `dueAt`. */
export interface DueDay {
  dueAt?: string | undefined;
  /** `YYYY-MM-DD`: the day a deadline from a fact or in business days names. */
  dueOn?: string | undefined;
  /** Passed already, as an instant deadline earlier today is. */
  overdue?: boolean | undefined;
}

/** An instant's wall-clock date in `timeZone` (UTC without one), as midnight UTC of that date. */
const wallDay = (instant: Date, timeZone?: string): Date => {
  const d = inZone(instant, timeZone);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

/** The deadline's day as midnight UTC of its wall-clock date, or undefined with no deadline. */
function dueDayOf(due: DueDay, timeZone?: string): Date | undefined {
  if (due.dueOn) return new Date(`${due.dueOn}T00:00:00Z`);
  return due.dueAt ? wallDay(new Date(due.dueAt), timeZone) : undefined;
}

/**
 * How many calendar days `day` (a wall-clock date at midnight UTC) is after `now`'s date in
 * `timeZone`: 0 today, 1 tomorrow, -2 two days ago. Days are dates, never 24-hour blocks.
 */
const daysFromToday = (day: Date, now: Date, timeZone?: string): number =>
  Math.round((day.getTime() - wallDay(now, timeZone).getTime()) / DAY);

/** How many calendar days ago an instant deadline passed, counted in `timeZone` as `plainDue` counts. */
export const daysSince = (dueAt: Date, now: Date, timeZone?: string): number =>
  -daysFromToday(wallDay(dueAt, timeZone), now, timeZone);

/**
 * A deadline as an email or an emailed page says it (wave 7, outside O4): the day, never the rule it
 * was counted by, which only the case page shows. A page, read as it is drawn, adds how far off:
 * "Due Tuesday 10 November 2026, in 19 days.", "Due tomorrow, Tuesday 10 November 2026.", "It was
 * due on Tuesday 10 November 2026, 2 days ago."; an email, read later than it is sent, names the day
 * alone: "Due Tuesday 10 November 2026.", "It was due on Tuesday 10 November 2026." Days are the
 * wall clock's in `timeZone`, the case calendar's.
 */
export function plainDue(
  due: DueDay,
  now: Date,
  timeZone?: string,
  relative = true,
): string | undefined {
  const day = dueDayOf(due, timeZone);
  if (!day) return undefined;
  const days = daysFromToday(day, now, timeZone);
  const named = `${weekdays[day.getUTCDay()]} ${formatDate(day)}`;
  const passed = days < 0 || (days === 0 && due.overdue === true);
  if (!relative) return passed ? `It was due on ${named}.` : `Due ${named}.`;
  if (days > 1) return `Due ${named}, in ${count(days, "day")}.`;
  if (days === 1) return `Due tomorrow, ${named}.`;
  if (days === 0) return passed ? `It was due today, ${named}.` : `Due today, ${named}.`;
  return `It was due on ${named}, ${days === -1 ? "yesterday" : `${count(-days, "day")} ago`}.`;
}

/** "4:05" or "1:02:09": how far into a meeting, from milliseconds, as a transcript shows it. */
export function formatOffset(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/**
 * "30,000.00", "-1,234,567.5": a decimal numeral with its whole part grouped in threes by commas.
 * Formatted by hand, not by a locale, so every host prints the same bytes; the fraction stays as
 * written. Anything that is not a plain numeral, such as an exponent, comes back as it is. One pass
 * over the digits: the first group takes what is left over from threes, and each group after it
 * takes three, so any length prints in linear time.
 */
export function groupDigits(numeral: string): string {
  const m = /^(-?)(\d+)(\.\d+)?$/.exec(numeral);
  if (!m) return numeral;
  const whole = m[2] as string;
  const first = whole.length % 3 || 3;
  const groups = [whole.slice(0, first)];
  for (let i = first; i < whole.length; i += 3) groups.push(whole.slice(i, i + 3));
  return `${m[1]}${groups.join(",")}${m[3] ?? ""}`;
}

export function renderLiteral(value: unknown): string {
  if (value === null || value === undefined) return "not set";
  if (isDateLiteral(value)) {
    const day = parseDay(value.date);
    return day ? formatDate(day) : value.date;
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return groupDigits(String(value));
  return value === "" ? "empty" : String(value);
}

export const literalType = (value: unknown): string =>
  typeof value === "number"
    ? "a number"
    : typeof value === "boolean"
      ? "yes or no"
      : isDateLiteral(value)
        ? "a date"
        : "text";

export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A definition's id as a name, where nothing names it: "expedited-sign-off" is "Expedited sign
 * off", so a reader never sees a raw key (principle 10).
 */
export const humanizeKey = (key: string): string =>
  capitalize(key.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim());

/**
 * A type's name in running text: "User guide" is "user guide". Only a first word that is a capital
 * and lowercase letters is lowered, so "NDA", "SOWs", "W-9", "SF-424" and "McKinsey" stay as written.
 */
export const lower = (s: string): string =>
  /^\p{Lu}\p{Ll}*(?:-\p{Ll}+)*(?![\p{L}\p{N}-])/u.test(s)
    ? s.charAt(0).toLowerCase() + s.slice(1)
    : s;

/** Ends a sentence with a full stop unless it already ends with punctuation, as a typed reason may. */
export const stop = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** "anyone with the Approver role", "anyone with the Buyer or Requester role"; beside the reader, "anyone else with ...". */
export const anyoneWith = (roles: string[], beside = false): string =>
  `anyone ${beside ? "else " : ""}with the ${joinNames(roles, "or")} role`;

/** How every sentence says a Requirement is discretionary. */
export const WHEN_NEEDED = "added only when needed";

/** ", under Procurement policy", or nothing with no Policy. */
const underPolicies = (policies: string[]): string =>
  policies.length ? `, under ${joinNames(policies)}` : "";

/** "Quote applies to every case.", or "... to every case, under Procurement policy." */
export const appliesToEveryCase = (name: string, policies: string[]): string =>
  `${name} applies to every case${underPolicies(policies)}.`;

/** "Legal review applies when Amount is at least 25,000, under Procurement policy." */
export const appliesWhen = (name: string, rule: string, policies: string[]): string =>
  `${name} applies when ${rule}${underPolicies(policies)}.`;

/**
 * How a sentence about an act ends: " on 3 May 2026: The reason.", or " on 3 May 2026." with none;
 * the day in `timeZone`, the case calendar's, when given.
 */
export const onDay = (at: Date, reason?: string, timeZone?: string): string =>
  ` on ${formatDate(at, timeZone)}${reason ? `: ${stop(reason)}` : "."}`;

/** "Purchase request response": how every sentence names a Form's response. */
export const formResponse = (form: string): string => `${form} response`;

/** "the Review stage": how every sentence names a Stage. */
export const theStage = (name: string): string => `the ${name} stage`;

/** "the Approved milestone": how every sentence names a Milestone. */
export const theMilestone = (name: string): string => `the ${name} milestone`;

/** "the Reviewed and Approved milestones": how a sentence names several. */
export const theMilestones = (names: string[]): string =>
  names.length === 1 ? theMilestone(names[0] as string) : `the ${joinNames(names)} milestones`;

/** Names by slug, from a list of references. */
export const bySlug = (list: { slug: string; name: string }[]): Record<string, string> =>
  Object.fromEntries(list.map((x) => [x.slug, x.name]));

/** Rule tables' names by id. */
export const tableNames = (tables: { id: string; name: string }[] = []): Record<string, string> =>
  Object.fromEntries(tables.map((t) => [t.id, t.name]));

/** A document type by its name, lowercase, or by its slug when the project has none by it. */
export const typeName = (types: Record<string, string>, slug: string): string =>
  lower(types[slug] ?? slug);

/**
 * A document entry's label, its role or else its type's name, and what it asks for: the label, or
 * "2 quote documents" for a minimum above one.
 */
export function documentAsk(
  entry: { type: string; role?: string | undefined; min?: number | undefined },
  types: Record<string, string>,
): { label: string; asks: string } {
  const label = entry.role ?? typeName(types, entry.type);
  const min = entry.min ?? 1;
  return { label, asks: min > 1 ? count(min, `${label} document`) : label };
}

/** "an approval", "a review". */
export const withArticle = (noun: string): string =>
  `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

const orderWords = {
  number: { "<": "less than", "<=": "at most", ">": "more than", ">=": "at least" },
  date: { "<": "before", "<=": "on or before", ">": "after", ">=": "on or after" },
} as const;

/**
 * "at least 25,000"; "person"; "not set"; "1 May 2026"; "on or after 1 May 2026"; a range in one
 * phrase, so "not" takes all of it: "from 0 to 25,000", "from 0 (not included) to 25,000", and an open
 * end of days as the closed day beside it, "from 2 May 2026 to 31 May 2026".
 */
function describeUnary(test: UnaryTest): string {
  if (test === null || typeof test !== "object" || isDateLiteral(test)) return renderLiteral(test);
  if ("op" in test)
    return `${orderWords[isDateLiteral(test.value) ? "date" : "number"][test.op]} ${renderLiteral(test.value)}`;
  const open = test.open ?? [];
  const end = (bound: number | { date: string }, side: "from" | "to", step: number) => {
    const day = isDateLiteral(bound) ? parseDay(bound.date) : undefined;
    if (!open.includes(side)) return renderLiteral(bound);
    return day ? formatDate(addCalendar(day, 0, step)) : `${renderLiteral(bound)} (not included)`;
  };
  return `from ${end(test.from, "from", 1)} to ${end(test.to, "to", -1)}`;
}

/** "Amount is at least 25,000"; "Category is services or works"; "Urgent is no or not set"; "Vendor is set". */
export function describeTests(attribute: string, tests: UnaryTests): string {
  if (tests === "-") return `${attribute} is set`;
  if (Array.isArray(tests)) {
    const parts = tests.map(describeUnary);
    return `${attribute} is ${joinNames(parts, "or")}`;
  }
  const [only] = tests.not;
  // A lone value left out, which not set passes too: "Urgent is no or not set", "Findings is not set to no".
  if (tests.not.length === 1 && typeof only === "boolean")
    return `${attribute} is ${renderLiteral(!only)} or not set`;
  if (tests.not.length === 1 && typeof only === "string" && only)
    return `${attribute} is not set to ${only}`;
  const parts = tests.not.map(describeUnary);
  if (parts.length === 2) return `${attribute} is neither ${parts[0]} nor ${parts[1]}`;
  return `${attribute} is not ${joinNames(parts, "or")}`;
}

/** The tests that hold where `tests` do not: "is set" for "is not set", a list for its negation. */
const negated = (tests: UnaryTests): UnaryTests =>
  tests === "-"
    ? [null]
    : !Array.isArray(tests)
      ? tests.not
      : tests.length === 1 && tests[0] === null
        ? "-"
        : { not: tests };

/** How a composition's parts join once said, `not` turning "and" to "or" and back. */
const joinerOf = (a: Applicability | Test, negate: boolean): "and" | "or" =>
  "any" in a !== negate ? "or" : "and";

type Composed = Extract<Applicability, { all: unknown } | { any: unknown }>;

/**
 * The parts a composition joins, a part that joins as its parent does said as its own parts, so one
 * list carries its serial commas; whether the first part is grouped.
 */
function joinedParts(
  a: Composed,
  names: { attributes: Record<string, string>; tables: Record<string, string> },
  negate: boolean,
): { parts: string[]; firstGrouped: boolean } {
  const joiner = joinerOf(a, negate);
  let firstGrouped = false;
  const parts = ("any" in a ? a.any : a.all).flatMap((x, i) => {
    let [inner, flip] = [x, negate];
    while ("not" in inner) [inner, flip] = [inner.not, !flip];
    const items = "any" in inner ? inner.any : "all" in inner ? inner.all : [];
    if (items.length < 2) return [describeApplicability(x, names, negate)];
    if (joinerOf(inner, flip) === joiner) return joinedParts(inner as Composed, names, flip).parts;
    const both = joinerOf(inner, flip) === "and" ? ["both", "all of"] : ["either", "one of"];
    firstGrouped ||= i === 0;
    return [`${both[items.length === 2 ? 0 : 1]} ${describeApplicability(x, names, negate)}`];
  });
  return { parts, firstGrouped };
}

/**
 * "Amount is at least 25,000 or Vendor is new": an `all` joined by "and", an `any` by "or", a
 * table's result under the table's name, `not` said by negating each test inside it, and a part
 * that joins otherwise than its parent grouped: "both Amount is at least 25,000 and Vendor is new,
 * or Urgent is yes".
 */
export function describeApplicability(
  a: Applicability | Test,
  names: { attributes: Record<string, string>; tables: Record<string, string> },
  negate = false,
): string {
  if ("not" in a) return describeApplicability(a.not, names, !negate);
  if ("attribute" in a || "table" in a)
    return describeTests(
      "table" in a
        ? (names.tables[a.table] ?? a.table)
        : (names.attributes[a.attribute] ?? a.attribute),
      negate ? negated(a.is) : a.is,
    );
  const joiner = joinerOf(a, negate);
  const { parts, firstGrouped } = joinedParts(a, names, negate);
  // A grouped part ends at a comma, the first of two too.
  return firstGrouped && parts.length === 2 ? parts.join(`, ${joiner} `) : joinNames(parts, joiner);
}

/**
 * How an uploaded file's document type was set (wave 7; docs/interaction-standard.md, EF-5), on its
 * evidence row wherever the approver reads it: "Type set by rule.", "Type chosen by Riley Requester.",
 * or a guess the person kept, "Type guessed by a check, kept by Riley Requester."
 */
export function typeSourceSentence(
  source: "only_type" | "file_name" | "check" | "person",
  person: string,
): string {
  if (source === "only_type") return "Type set by rule.";
  if (source === "person") return `Type chosen by ${person}.`;
  const by = source === "check" ? "by a check" : "from its file name";
  return `Type guessed ${by}, kept by ${person}.`;
}

/** Where a fact's value came from when it was taken from a file (wave 7): "from the quote, accepted by Riley Requester". */
export const factSourceSentence = (document: string, person: string): string =>
  `from the ${lower(document)}, accepted by ${person}`;
