import { plainDue } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";

/**
 * A deadline as an email or an emailed page says it (wave 7, outside O4): its day, "Due Tuesday 10
 * November 2026.", and on a page how far off; a paused one, or one waiting for its fact, as the
 * case says it.
 */
export function dueOf(
  r: Pick<
    Evaluation["requirements"][number],
    "dueAt" | "dueOn" | "dueSentence" | "pausedSince" | "overdue"
  >,
  now: Date,
  timeZone: string | undefined,
  /** A page adds how far off; an email, read later, names the day alone. */
  relative: boolean,
): { due?: string } {
  const due = r.dueAt && !r.pausedSince ? plainDue(r, now, timeZone, relative) : r.dueSentence;
  return due ? { due } : {};
}
