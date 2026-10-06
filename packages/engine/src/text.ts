import type { Test, UnaryTest, UnaryTests } from "@ofrecord/schemas";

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

export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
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

/** "3 May 2026", in UTC, without locale dependence. */
export function formatDate(date: Date): string {
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

const two = (n: number): string => String(n).padStart(2, "0");

/** "3 May 2026, 14:05 UTC": the date, then the 24-hour time in UTC, seconds dropped. */
export function formatDateTime(date: Date): string {
  return `${formatDate(date)}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())} UTC`;
}

/**
 * "3 May 2026, 14:05:07 UTC": the date, then the 24-hour time in UTC to the second, for an instant
 * a reader may need to match exactly, such as an Audit package's `as_of` and its timeline.
 */
export function formatInstant(date: Date): string {
  return `${formatDate(date)}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} UTC`;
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
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return groupDigits(String(value));
  return value === "" ? "empty" : String(value);
}

export const literalType = (value: unknown): string =>
  typeof value === "number" ? "a number" : typeof value === "boolean" ? "yes or no" : "text";

export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** A type's name in running text: "User guide" is "user guide"; "NDA" and "SOWs" stay. */
export const lower = (s: string): string =>
  /^\p{Lu}{2}/u.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);

/** Ends a sentence with a full stop unless it already ends with punctuation, as a typed reason may. */
export const stop = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** "the Approved milestone": how every sentence names a Milestone. */
export const theMilestone = (name: string): string => `the ${name} milestone`;

/** Names by slug, from a list of references. */
export const bySlug = (list: { slug: string; name: string }[]): Record<string, string> =>
  Object.fromEntries(list.map((x) => [x.slug, x.name]));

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

/** "at least 25,000"; "person"; "not set". */
function describeUnary(test: UnaryTest): string {
  if (test !== null && typeof test === "object") {
    const value = renderLiteral(test.value);
    switch (test.op) {
      case "<":
        return `less than ${value}`;
      case "<=":
        return `at most ${value}`;
      case ">":
        return `more than ${value}`;
      case ">=":
        return `at least ${value}`;
    }
  }
  return renderLiteral(test);
}

/** "Amount is at least 25,000"; "Category is services or works"; "Urgent is not yes"; "Vendor is set". */
export function describeTests(attribute: string, tests: UnaryTests): string {
  if (tests === "-") return `${attribute} is set`;
  if (Array.isArray(tests)) {
    const parts = tests.map(describeUnary);
    return `${attribute} is ${joinNames(parts, "or")}`;
  }
  const parts = tests.not.map(describeUnary);
  if (parts.length === 1) return `${attribute} is not ${parts[0]}`;
  if (parts.length === 2) return `${attribute} is neither ${parts[0]} nor ${parts[1]}`;
  return `${attribute} is not ${joinNames(parts, "or")}`;
}

export function describeApplicability(
  tests: Test[],
  attributeNames: Record<string, string>,
): string {
  return joinNames(
    tests.map((t) => describeTests(attributeNames[t.attribute] ?? t.attribute, t.is)),
  );
}
