import type { ProcessDefinition } from "@ofrecord/schemas";
import {
  ALWAYS,
  addWorkingDays,
  localDay,
  localTime,
  subtractWorkingDays,
  type WorkingCalendar,
} from "./calendar.ts";
import { lastDay } from "./dates.ts";

/** A Process's reminders, as three numbers and a cap (docs/process-definition.md, Reminders). */
export type Reminders = NonNullable<ProcessDefinition["reminders"]>;

/** The reminders of a Process that sets none and an Organization that sets no default. */
export const DEFAULT_REMINDERS: Reminders & { max: number } = {
  firstAfterDays: 1,
  everyDays: 2,
  warnBeforeDays: 1,
  max: 5,
};

/** The hour of the working day a reminder is sent at, in the calendar's zone. */
const REMINDER_HOUR = 9;

/** One reminder an Assignment is due: when, and whether it is the warning before the deadline. */
export interface Reminder {
  at: Date;
  warning: boolean;
}

/**
 * The reminders an Assignment opened at `openedAt` is sent while it waits (docs/process-definition.md,
 * Reminders), oldest first, at most `max`: the first at 09:00 on the `firstAfterDays`th working day
 * after the day it opened, then every `everyDays` working days, each in the calendar's zone; and,
 * with a deadline, the warning at 09:00 `warnBeforeDays` working days before its day, which
 * replaces any reminder from that day on. None falls at or after the deadline, when the overdue
 * notice and the escalation take over, and none before the Assignment opened. Without a deadline
 * the reminders run to the cap. No reminder decides anything.
 */
export function reminderTimes(
  input: { openedAt: Date; dueAt?: Date | undefined },
  reminders: Reminders,
  calendar: WorkingCalendar = ALWAYS,
): Reminder[] {
  const max = reminders.max ?? DEFAULT_REMINDERS.max;
  if (max <= 0) return [];
  const zone = calendar.timeZone;
  const due = input.dueAt?.getTime();
  const warning = warningAt(input, reminders, calendar);
  const stop = warning ? localDay(warning, zone).getTime() : due;
  const out: Reminder[] = [];
  // The warning is kept under the cap: it is the one that says the deadline is near.
  const regular = warning ? max - 1 : max;
  let day = addWorkingDays(localDay(input.openedAt, zone), reminders.firstAfterDays, calendar);
  while (out.length < regular) {
    const at = localTime(day, REMINDER_HOUR, zone);
    if (stop !== undefined && (warning ? day.getTime() >= stop : at.getTime() >= stop)) break;
    out.push({ at, warning: false });
    day = addWorkingDays(day, Math.max(1, reminders.everyDays), calendar);
  }
  if (warning) out.push({ at: warning, warning: true });
  return out;
}

/** The warning before the deadline, when there is one to give after the Assignment opened. */
function warningAt(
  input: { openedAt: Date; dueAt?: Date | undefined },
  reminders: Reminders,
  calendar: WorkingCalendar,
): Date | undefined {
  if (!input.dueAt || reminders.warnBeforeDays <= 0) return undefined;
  // The day the deadline falls on: a deadline at a midnight ends the day before it.
  const dueDay = localDay(lastDay(input.dueAt), calendar.timeZone);
  const day = subtractWorkingDays(dueDay, reminders.warnBeforeDays, calendar);
  const at = localTime(day, REMINDER_HOUR, calendar.timeZone);
  return at > input.openedAt && at < input.dueAt ? at : undefined;
}
