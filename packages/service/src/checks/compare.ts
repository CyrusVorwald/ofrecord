import { DAY_MS, dayOf, formatDate, parseDay } from "@ofrecord/engine";
import { groupDigits } from "@ofrecord/schemas/number-format";

/**
 * Values compared in code (docs/assisted-submission.md, The Check: comparisons run in code): the
 * model only finds a value in the text, and the service parses it to the Check's kind and compares
 * it with the field or fact the Check names. Every value is a decimal string, compared as an
 * integer scaled to the most decimal places of the three, so no binary fraction moves a boundary;
 * a date is its day number. Currency codes are not compared.
 */
type ValueKind = "number" | "amount" | "date" | "text";
type Op = "=" | "<" | "<=" | ">" | ">=";

/** A value as compared, and as a person reads it. */
interface Parsed {
  value: string;
  text: string;
}

const months =
  "january february march april may june july august september october november december".split(
    " ",
  );

/** The day of a calendar date, or null for one that does not exist. */
function day(year: string, month: number, date: string): Parsed | null {
  const at = parseDay(`${year}-${String(month).padStart(2, "0")}-${date.padStart(2, "0")}`);
  return at ? { value: String(at.getTime() / DAY_MS), text: formatDate(at) } : null;
}

/** A month by its whole name or its first three letters; 0 for any other word. */
const month = (name: string) => {
  const word = name.toLowerCase();
  return months.findIndex((m) => m === word || m.slice(0, 3) === word) + 1;
};

/**
 * The first date written in the text: `2026-05-03`, `3 May 2026`, or `May 3, 2026`. A slashed date
 * is not read, since its order of day and month is unknown.
 */
function parseDate(text: string): Parsed | null {
  const found = [
    { match: /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text), y: 1, m: 2, d: 3 },
    { match: /\b(\d{1,2}) ([a-z]{3,9})\.?,? (\d{4})\b/i.exec(text), y: 3, m: 2, d: 1 },
    { match: /\b([a-z]{3,9})\.? (\d{1,2}),? (\d{4})\b/i.exec(text), y: 3, m: 1, d: 2 },
  ].flatMap(({ match, y, m, d }) => {
    if (!match) return [];
    const word = match[m] as string;
    const number = /^\d+$/.test(word) ? Number(word) : month(word);
    return number
      ? [{ at: match.index, y: match[y] as string, m: number, d: match[d] as string }]
      : [];
  });
  const first = found.sort((a, b) => a.at - b.at)[0];
  return first ? day(first.y, first.m, first.d) : null;
}

/**
 * The first numeral in the text, its grouping dropped, so a currency sign or code before or after
 * it is left out: "USD 1,200.00" is 1200.00. When it carries both `.` and `,`, the last is the
 * decimal separator: "1.200,00" is 1200.00.
 */
function parseNumber(text: string): Parsed | null {
  const found = /-?\d{1,3}(?:\.\d{3})+,\d+|-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/.exec(
    text,
  );
  if (!found) return null;
  const raw = found[0];
  const numeral =
    raw.includes(".") && raw.lastIndexOf(",") > raw.lastIndexOf(".")
      ? raw.replaceAll(".", "").replace(",", ".")
      : raw.replaceAll(",", "");
  return { value: numeral, text: groupDigits(numeral) };
}

/** A short text as compared: its words, lower case, one space apart. */
const normalText = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/** A short text found, such as a name: as written, its spacing tidied; null for none or a long one. */
function parseText(text: string): Parsed | null {
  const tidy = text.trim().replace(/\s+/g, " ");
  return tidy && tidy.length <= 200 ? { value: normalText(tidy), text: tidy } : null;
}

/** What the model found, read as the Check's kind; null when it does not parse. */
export const parseValue = (of: ValueKind, text: string): Parsed | null => {
  if (of === "text") return parseText(text);
  return of === "date" ? parseDate(text) : parseNumber(text);
};

const decimal = (text: string) => (/^-?\d+(\.\d+)?$/.test(text) ? text : null);

/**
 * A stored field or fact value as compared: a currency's amount, a number or rating, a date, or a
 * time's date in UTC; null for any other, or for a date that does not exist.
 */
export function expectedValue(type: string, value: unknown): string | null {
  if (type === "text" || type === "long_text")
    return typeof value === "string" && value.trim() ? normalText(value) : null;
  if (type === "number" || type === "rating")
    return typeof value === "number" ? decimal(String(value)) : null;
  if (type === "currency") return decimal(String((value as { amount?: unknown } | null)?.amount));
  const at = type === "date" || type === "timestamp" ? dayOf(value) : undefined;
  return at === undefined ? null : String(at / DAY_MS);
}

/**
 * A number as a plain decimal string, never in exponent form: `1e-7` is `0.0000001` and `1e21` is
 * `1000000000000000000000`, from the shortest digits that read back as the number (service C-8).
 */
function plainDecimal(n: number): string {
  const [digits = "", power = "0"] = String(n).split("e");
  const exponent = Number(power);
  if (exponent === 0) return digits;
  const sign = digits.startsWith("-") ? "-" : "";
  const [whole = "", fraction = ""] = digits.replace("-", "").split(".");
  const all = whole + fraction;
  const point = whole.length + exponent;
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${all}`;
  if (point >= all.length) return `${sign}${all}${"0".repeat(point - all.length)}`;
  return `${sign}${all.slice(0, point)}.${all.slice(point)}`;
}

/** A decimal string as an integer of `scale` decimal places. */
const scaled = (text: string, scale: number): bigint => {
  const [whole = "", fraction = ""] = text.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
};

/**
 * Whether `found` stands to `expected` as `op` says, within `within` (days for a date): equal when
 * they differ by `within` at most; an inequality widened by it.
 */
export function compareValues(found: string, expected: string, op: Op, within = 0): boolean {
  // A text compares equal only, as its normal form; no order between names.
  if (decimal(found) === null || decimal(expected) === null)
    return op === "=" && found === expected;
  const texts = [found, expected, plainDecimal(within)];
  const scale = Math.max(...texts.map((t) => t.split(".")[1]?.length ?? 0));
  const [f, e, w] = texts.map((t) => scaled(t, scale)) as [bigint, bigint, bigint];
  switch (op) {
    case "=":
      return (f > e ? f - e : e - f) <= w;
    case "<":
      return f < e + w;
    case "<=":
      return f <= e + w;
    case ">":
      return f > e - w;
    case ">=":
      return f >= e - w;
  }
}
