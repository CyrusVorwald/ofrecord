import { formatDate, groupDigits } from "@ofrecord/engine";

/**
 * Values compared in code (docs/assisted-submission.md, The Check: comparisons run in code): the
 * model only finds a value in the text, and the service parses it to the Check's kind and compares
 * it with the field or fact the Check names. Every value is a decimal string, compared as an
 * integer scaled to the most decimal places of the three, so no binary fraction moves a boundary;
 * a date is its day number. Currency codes are not compared.
 */
type ValueKind = "number" | "amount" | "date";
type Op = "=" | "<" | "<=" | ">" | ">=";

/** A value as compared, and as a person reads it. */
interface Parsed {
  value: string;
  text: string;
}

const DAY_MS = 86_400_000;
const months =
  "january february march april may june july august september october november december".split(
    " ",
  );

/** The day of a calendar date, or null for one that does not exist. */
function day(year: number, month: number, date: number): Parsed | null {
  const at = new Date(Date.UTC(year, month - 1, date));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== date)
    return null;
  return { value: String(at.getTime() / DAY_MS), text: formatDate(at) };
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
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (iso) return day(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dayFirst = /\b(\d{1,2}) ([a-z]{3,9})\.?,? (\d{4})\b/i.exec(text);
  if (dayFirst && month(dayFirst[2] as string))
    return day(Number(dayFirst[3]), month(dayFirst[2] as string), Number(dayFirst[1]));
  const monthFirst = /\b([a-z]{3,9})\.? (\d{1,2}),? (\d{4})\b/i.exec(text);
  if (monthFirst && month(monthFirst[1] as string))
    return day(Number(monthFirst[3]), month(monthFirst[1] as string), Number(monthFirst[2]));
  return null;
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

/** What the model found, read as the Check's kind; null when it does not parse. */
export const parseValue = (of: ValueKind, text: string): Parsed | null =>
  of === "date" ? parseDate(text) : parseNumber(text);

const decimal = (text: string) => (/^-?\d+(\.\d+)?$/.test(text) ? text : null);

/**
 * A stored field or fact value as compared: a currency's amount, a number or rating, a date, or a
 * time's date in UTC; null for any other, or for a date that does not exist.
 */
export function expectedValue(type: string, value: unknown): string | null {
  if (type === "number" || type === "rating")
    return typeof value === "number" ? decimal(String(value)) : null;
  if (type === "currency") return decimal(String((value as { amount?: unknown } | null)?.amount));
  if (typeof value !== "string") return null;
  if (type === "date") return parseDate(value)?.value ?? null;
  const at = Date.parse(value);
  return type === "timestamp" && Number.isFinite(at) ? String(Math.floor(at / DAY_MS)) : null;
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
  const texts = [found, expected, String(within)];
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
