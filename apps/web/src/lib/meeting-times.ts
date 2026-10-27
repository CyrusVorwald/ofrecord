import { inputOfInstant } from "./format";

/** The times and addresses the meeting forms take, worked out apart from the forms. */

/** The next whole half hour from `now`, at least ten minutes off. */
export function startsOf(now: Date): Date {
  const half = 30 * 60_000;
  return new Date(Math.ceil((now.getTime() + 10 * 60_000) / half) * half);
}

/** An instant as a `datetime-local` input holds it, in the zone times are shown in. */
export const localInput = (at: Date): string => inputOfInstant(at);

/** How long a meeting may be scheduled for, in minutes, and their words. */
export const durations = [
  ["15", "15 minutes"],
  ["30", "30 minutes"],
  ["45", "45 minutes"],
  ["60", "1 hour"],
  ["90", "1 hour 30 minutes"],
  ["120", "2 hours"],
] as const;

/** The addresses in free text, each once, lowercase, separated by commas, spaces, or lines. */
export function emailsIn(text: string): string[] {
  const found = text
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
  return [...new Set(found)];
}
