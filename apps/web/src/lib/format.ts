import type {
  CheckAnswer,
  Requirement,
  RequirementStatus,
  StageEvaluation,
} from "@ofrecord/schemas";
import { clockText } from "@ofrecord/schemas/clock";
import type { AttributeTypeName, ChecksCeiling, caseStates } from "@ofrecord/schemas/lists";
import { instantOfWallTime, wallTime } from "@ofrecord/schemas/wall-time";

// The little the client words itself: identifiers and instants, an instant in the reader's zone.

let chosenZone: string | null = null;
let hourCycle: "h23" | "h12" = "h23";

/** The device's own IANA zone. */
const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/**
 * The reader's IANA time zone, which every instant the app shows is said in, as GitHub's
 * relative-time element and Linear say theirs: the page's `data-time-zone` where a story or a test
 * pins one, as GitHub reads the nearest `time-zone` attribute; else the zone the reader chose on
 * Profile (wave 7, D-14; one the browser reported is not a choice, review S6); else the device's.
 */
export const readerZone = (): string => pinnedZone() ?? deviceZone();

/**
 * The zone a page or the reader pinned, or null when times follow the device's own clock, whose
 * local fields then need no converting.
 */
export const pinnedZone = (): string | null =>
  (typeof document === "undefined" ? undefined : document.documentElement.dataset.timeZone) ||
  chosenZone ||
  null;

/**
 * Holds what `whoami` says of how the reader reads times: the zone they chose (null, the device's)
 * and their time format, "24h" ("14:05") or "12h" ("2:05 pm"), for every time shown after.
 */
export const holdReaderTime = (zone: string | null, format: "24h" | "12h"): void => {
  const cycle = format === "12h" ? "h12" : "h23";
  if (chosenZone === zone && hourCycle === cycle) return;
  chosenZone = zone;
  hourCycle = cycle;
  for (const listener of readerListeners) listener();
};

const readerListeners = new Set<() => void>();
/** Hears each change of how the reader reads times, so what shows a time draws again (N5). */
export const onReaderTime = (listener: () => void) => {
  readerListeners.add(listener);
  return () => void readerListeners.delete(listener);
};
/** How the reader reads times now, as one string that changes with either part. */
export const readerTimeKey = (): string => `${chosenZone ?? ""}|${hourCycle}`;
/** The zone the reader chose, as `holdReaderTime` holds it; null, the device's. */
export const heldZone = (): string | null => chosenZone;

/** The reader's time format, as `holdReaderTime` holds it. */
export const readerFormat = (): "24h" | "12h" => (hourCycle === "h12" ? "12h" : "24h");

/**
 * The wall clock of `timeZone` (null, the device's) at `instant`, as a Date whose UTC fields read
 * it (review S6, R3-S1): the When chooser works out "tomorrow 9am" on it with UTC arithmetic, in
 * the zone every time is shown in, and no device-local Date is ever made of another zone's wall
 * time, which the device's own clock change would shift. One reading of a zone's wall clock with
 * the engine's (`wallTime`, review R2-N3).
 */
export function wallOf(instant: Date, timeZone: string | null): Date {
  if (timeZone !== null) return new Date(wallTime(instant, timeZone));
  return new Date(
    Date.UTC(
      instant.getFullYear(),
      instant.getMonth(),
      instant.getDate(),
      instant.getHours(),
      instant.getMinutes(),
      instant.getSeconds(),
      instant.getMilliseconds(),
    ),
  );
}

/**
 * The instant whose wall clock in `timeZone` (null, the device's) reads what `wall`'s UTC fields
 * read; a wall time a clock change skips or repeats is read by `instantOfWallTime`'s rule, and on
 * the device's own clock as the device reads it.
 */
export function instantOfWall(wall: Date, timeZone: string | null): Date {
  if (timeZone !== null) return instantOfWallTime(wall.getTime(), timeZone);
  return new Date(
    wall.getUTCFullYear(),
    wall.getUTCMonth(),
    wall.getUTCDate(),
    wall.getUTCHours(),
    wall.getUTCMinutes(),
    wall.getUTCSeconds(),
    wall.getUTCMilliseconds(),
  );
}

/**
 * An instant as a `datetime-local` field holds it, "2026-10-16T14:30", on the wall clock of the zone
 * every time is shown in, so the field and the time shown beside it agree (review R2-S5, R3-S1).
 */
export function inputOfInstant(instant: Date | string): string {
  const d = wallOf(new Date(instant), pinnedZone());
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}T${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}

/** The instant a `datetime-local` field's "2026-10-16T14:30" names in that zone; none when unread. */
export function instantOfInput(text: string): Date | undefined {
  const found = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text);
  if (!found) return undefined;
  const [y, mo, d, h, mi] = found.slice(1).map(Number) as [number, number, number, number, number];
  return instantOfWall(new Date(Date.UTC(y, mo - 1, d, h, mi)), pinnedZone());
}

/** A time of day by its hour and minute as the reader reads times: "09:00", or "9:00 am". */
export function clockWords(h: number, m: number): string {
  return clockText(h, m, readerFormat());
}

let calendar = "UTC";
const calendarListeners = new Set<() => void>();
/** The Organization calendar's zone, which deadline days are counted and named in; UTC with none. */
export const calendarZone = (): string => calendar;
/** Hears each change of the calendar's zone, so what names a deadline's day draws again (N3). */
export const onCalendarZone = (listener: () => void) => {
  calendarListeners.add(listener);
  return () => void calendarListeners.delete(listener);
};
/** Holds the calendar's zone `whoami` names, null for UTC, for every deadline day shown after. */
export const holdCalendarZone = (zone: string | null): void => {
  if (calendar === (zone ?? "UTC")) return;
  calendar = zone ?? "UTC";
  for (const listener of calendarListeners) listener();
};

const formats = new Map<string, Intl.DateTimeFormat>();
/** `YYYY-MM-DD` is Canada's day; a zone's short name, "EDT", is the United States' ("GMT-4" in Britain's). */
const locales: Record<string, string> = { iso: "en-CA", zone: "en-US" };
/** One formatter per shape and zone, made once, since making one is the costly part. */
function formatter(shape: string, timeZone: string, options: Intl.DateTimeFormatOptions) {
  // A time of day follows the reader's time format (wave 7, D-14).
  const cycle = options.hourCycle
    ? hourCycle === "h12"
      ? { hourCycle, hour: "numeric" as const }
      : { hourCycle }
    : {};
  const key = `${shape}:${timeZone}:${cycle.hourCycle ?? ""}`;
  let made = formats.get(key);
  if (!made) {
    made = new Intl.DateTimeFormat(locales[shape] ?? "en-GB", { ...options, ...cycle, timeZone });
    formats.set(key, made);
  }
  return made;
}

/** A day alone, `YYYY-MM-DD`, which names a day wherever it is read, never an instant. */
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * A day as the engine writes one, "27 September 2026": an instant's day in the reader's zone, or in
 * `timeZone` when given; a day alone (`YYYY-MM-DD`) as itself.
 */
export const formatDate = (value: string, timeZone = readerZone()): string =>
  formatter("day", isDay(value) ? "UTC" : timeZone, {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(value));
/** A day as a list's column says it, "27 Sept": an instant's in the reader's zone, a day as itself. */
export const formatShortDate = (value: string, timeZone = readerZone()): string =>
  formatter("short", isDay(value) ? "UTC" : timeZone, { day: "numeric", month: "short" }).format(
    new Date(value),
  );
/**
 * A month and year, as Linear's Joined column says it, "Oct 2026": an instant's in the reader's
 * zone, so a member who joined late on 31 October in New York never reads as November (CMP-3).
 */
export const formatMonth = (value: string, timeZone = readerZone()): string =>
  formatter("month", timeZone, { month: "short", year: "numeric" }).format(new Date(value));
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

/** The day after `day`, `YYYY-MM-DD`, wherever it is read. */
export const nextDay = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * The last day something that ends at a midnight holds, as an instant: the one just before its end
 * (wave 7; final review I7), named by `formatDate` in the zone its days were named in.
 */
export const lastDayOf = (endsAt: string): string => new Date(Date.parse(endsAt) - 1).toISOString();

/** Today as a UTC day, `YYYY-MM-DD`, the day a policy's versions are in force by. */
export const utcDay = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

/**
 * How long ago an instant was, as a list's right edge says it: "now", "5m", "2h", "3d", "4mo", "2y";
 * the one relative time the web app writes, `formatAgo` its form inside a line.
 */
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
 * How long ago an instant was, inside a line, in the one short form `formatAge` writes, as Linear's
 * activity says "created the issue · 1d ago" (final review I9): "just now", "5m ago", "2h ago",
 * "3d ago", and from a week back its date, "27 September 2026", which a history reads better than
 * "4mo ago". Each use gives the exact instant on hover (`title`).
 */
export function formatAgo(instant: string, now: Date = new Date()): string {
  if (now.getTime() - new Date(instant).getTime() >= WEEK_MS) return formatDate(instant);
  const age = formatAge(instant, now);
  return age === "now" ? "just now" : `${age} ago`;
}

const WEEK_MS = 7 * 86_400_000;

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
const two = (n: number) => String(n).padStart(2, "0");

/** The zone's short name at an instant, "EDT", "BST", "UTC", or "GMT-3" where it has none. */
const zoneName = (instant: string, timeZone: string): string =>
  formatter("zone", timeZone, { timeZoneName: "short" })
    .formatToParts(new Date(instant))
    .find((part) => part.type === "timeZoneName")?.value ?? timeZone;

/**
 * "3 May 2026, 10:05 EDT": a day and the time to the minute in the reader's zone, named, as
 * GitHub's title names it.
 */
export const formatDateTime = (instant: string, timeZone = readerZone()): string =>
  `${formatDate(instant, timeZone)}, ${formatTime(instant, timeZone)} ${zoneName(instant, timeZone)}`;
/**
 * "Thu 16 Oct, 14:00 BST", or "2:00 pm" for a 12-hour reader: a meeting's day and time in the
 * reader's zone, named (review S11).
 */
export const formatWeekdayTime = (instant: string, timeZone = readerZone()): string =>
  `${formatter("weekday", timeZone, { weekday: "short", day: "numeric", month: "short" })
    .format(new Date(instant))
    .replace(",", "")}, ${formatTime(instant, timeZone)} ${zoneName(instant, timeZone)}`;
/** "3 May 2026, 10:05:07 EDT": to the second, for an instant a reader may need to match exactly. */
export const formatInstant = (instant: string, timeZone = readerZone()): string =>
  `${formatDate(instant, timeZone)}, ${formatter("second", timeZone, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(instant))} ${zoneName(instant, timeZone)}`;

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

/** The currency of the country a working calendar's zone is in, where it is plain; else none. */
const zoneCurrencies: [RegExp, string][] = [
  [/^Europe\/(London|Belfast|Guernsey|Jersey|Isle_of_Man)$/, "GBP"],
  [
    /^Europe\/(Dublin|Paris|Berlin|Madrid|Rome|Amsterdam|Brussels|Vienna|Lisbon|Helsinki|Athens|Luxembourg|Bratislava|Ljubljana|Tallinn|Riga|Vilnius|Malta|Zagreb)$|^Asia\/Nicosia$/,
    "EUR",
  ],
  [/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Whitehorse)$/, "CAD"],
  [/^Australia\//, "AUD"],
  [/^Pacific\/Auckland$/, "NZD"],
  [/^Asia\/Tokyo$/, "JPY"],
  [/^Asia\/(Kolkata|Calcutta)$/, "INR"],
];

/**
 * The currency a new currency attribute or form field starts with (authoring A18, review S4): a
 * real value to change, not a placeholder that reads as one. The organization keeps no currency of
 * its own, so it is guessed from its working calendar's zone, US dollars wherever that says nothing
 * plainer; a field saving to a currency attribute takes that attribute's instead.
 */
export const startingCurrency = (timeZone: string | null | undefined): string =>
  zoneCurrencies.find(([zone]) => zone.test(timeZone ?? ""))?.[1] ?? "USD";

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
  text: "A name or short text",
};

/** A decimal amount as a person reads it, its whole part grouped: "1050.00" is "1,050.00". */
export const groupAmount = (amount: string): string =>
  /^-?\d+(\.\d+)?$/.test(amount)
    ? amount.replace(
        /^(-?)(\d+)/,
        (_, sign: string, whole: string) => sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
      )
    : amount;

/** Each comparison as a test of when a requirement applies and a value check name it. */
export const comparisonLabels: Record<ValueAnswer["compare"]["op"], string> = {
  "=": "is",
  ">=": "is at least",
  ">": "is more than",
  "<=": "is at most",
  "<": "is less than",
};

/** An instant's time of day in the reader's zone, "14:02", as a list grouped by day shows it under its day. */
export const formatTime = (instant: string, timeZone = readerZone()): string =>
  formatter("time", timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(instant),
  );

/** An instant's day in `timeZone`, `YYYY-MM-DD`. */
const dayIn = (instant: Date, timeZone: string): string =>
  formatter("iso", timeZone, { year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);

/** The calendar day before `YYYY-MM-DD`, whatever a clock change makes of the hours (N2). */
const dayBefore = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/** A day as a list's group heading names it, in the reader's zone: "Today", "Yesterday", else its date. */
function dayHeading(instant: string, now: Date, timeZone: string): string {
  const day = dayIn(new Date(instant), timeZone);
  if (day === dayIn(now, timeZone)) return "Today";
  if (day === dayBefore(dayIn(now, timeZone))) return "Yesterday";
  return formatDate(instant, timeZone);
}

/** Items in their order, grouped by the reader's day of each one's instant, as Linear's history groups. */
export function byDay<T>(
  items: readonly T[],
  instantOf: (item: T) => string,
  now = new Date(),
  timeZone = readerZone(),
) {
  const groups: { heading: string; items: T[] }[] = [];
  for (const item of items) {
    const heading = dayHeading(instantOf(item), now, timeZone);
    const last = groups.at(-1);
    if (last?.heading === heading) last.items.push(item);
    else groups.push({ heading, items: [item] });
  }
  return groups;
}

const whole = new Intl.NumberFormat("en");

/** A count's noun, one or many, for a phrase where the number stands elsewhere: "case", "cases". */
const noun = (n: number, one: string, many = `${one}s`): string => (n === 1 ? one : many);

/**
 * A count with its noun, the number grouped as a reader reads it: "1 case", "1,204 cases" (final
 * review I12; quality sweep A-9). The one way the web app writes a counted noun.
 */
export const counted = (n: number, one: string, many = `${one}s`): string =>
  `${whole.format(n)} ${noun(n, one, many)}`;

/** A name as a common noun inside a sentence: its first letter lowercased unless it starts an acronym. */
const asNoun = (name: string) =>
  /^\p{Lu}\p{Ll}/u.test(name) ? `${name.charAt(0).toLowerCase()}${name.slice(1)}` : name;

/**
 * A count with an object's names, lowercase as the glossary writes common nouns but for an
 * acronym, kept as authored: "196 vendors", "3 NASA grants" (review nit: "nasa grants").
 */
export const countedNames = (n: number, { one, many }: { one: string; many: string }): string =>
  counted(n, asNoun(one), asNoun(many));

/** A count as a reader reads it, grouped: "1,204". */
export const grouped = (n: number): string => whole.format(n);
