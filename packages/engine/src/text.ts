/** Sentence helpers. Every user-facing sentence in the engine is built here or in findings, refusals, and explain. */

export const q = (name: string): string => `'${name}'`;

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

export function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / 86_400_000);
}

export function renderLiteral(value: unknown): string {
  if (value === null || value === undefined) return "not set";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return value.toLocaleString("en-US");
  return String(value);
}

export const literalType = (value: unknown): string =>
  value === null
    ? "not set"
    : typeof value === "number"
      ? "a number"
      : typeof value === "boolean"
        ? "yes or no"
        : "text";

export const kindLabel: Record<string, string> = {
  review: "review",
  approval: "approval",
  submission: "submission",
  acknowledgement: "acknowledgement",
};

export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "an approval", "a review". */
export const withArticle = (noun: string): string =>
  `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
