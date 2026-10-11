import type { AssignmentListItem } from "@ofrecord/schemas";
import { keys } from "./keys";
import { assignmentOf, type WorkRow } from "./work";
import { useUndoableWrite } from "./writes";

// Snoozing a row of My work (docs/client-architecture.md, My work): the reader's own, sent once on
// a choice and shown when the server answers, then said in a toast with Undo, as Linear's and
// Superhuman's snooze are.

const HOUR = 3_600_000;

/** `day` at 9:00 in the reader's own time zone, the hour a snooze to a day ends. */
const nineOn = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9);
const addDays = (day: Date, days: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);

export interface SnoozePreset {
  id: "hour" | "later" | "tomorrow" | "week";
  label: string;
  at: Date;
}

/** `hours` on from `now`, to the minute. */
const hoursOn = (now: Date, hours: number) => {
  const at = new Date(now.getTime() + hours * HOUR);
  at.setSeconds(0, 0);
  return at;
};

/**
 * The times the snooze menu offers from `now`, in the reader's own time zone, as Linear's Remind me
 * does: in an hour and later today, an hour and three hours on to the minute; tomorrow at 9:00; and
 * next week, the coming Monday at 9:00.
 */
export function snoozePresets(now: Date): SnoozePreset[] {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { id: "hour", label: "In an hour", at: hoursOn(now, 1) },
    { id: "later", label: "Later today", at: hoursOn(now, 3) },
    { id: "tomorrow", label: "Tomorrow", at: nineOn(addDays(now, 1)) },
    { id: "week", label: "Next week", at: nineOn(addDays(now, toMonday)) },
  ];
}

/**
 * A day picked, `YYYY-MM-DD`, at a time typed, `HH:MM` (9:00 when none), in the reader's own time
 * zone; undefined for a day the calendar lacks or a time the clock does.
 */
export function pickedTime(day: string, time = ""): Date | undefined {
  const [y, m, d] = day.split("-").map(Number);
  const [hour, minute] = (time || "09:00").split(":").map(Number);
  if (!y || !m || !d || hour === undefined || minute === undefined) return undefined;
  if (!(hour >= 0 && hour < 24 && minute >= 0 && minute < 60)) return undefined;
  const at = new Date(y, m - 1, d, hour, minute);
  return at.getDate() === d ? at : undefined;
}

/** `date`'s day, `YYYY-MM-DD`, as a date field holds it, in the reader's own time zone. */
export function dayOf(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The day a picker starts on: tomorrow, as a date field holds it. */
export const firstPickable = (now: Date) => dayOf(addDays(now, 1));

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * When a snooze ends, as the reader's own clock reads it: "today, 15:40", "tomorrow, 09:00", or
 * "Mon 12 Oct, 09:00".
 */
export function formatSnoozeTime(instant: Date | string, now: Date = new Date()): string {
  const at = new Date(instant);
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (sameDay(at, now)) return `today, ${time.format(at)}`;
  if (sameDay(at, addDays(now, 1))) return `tomorrow, ${time.format(at)}`;
  return dayAndTime.format(at);
}

/** What the reader is told once a snooze is applied, by the server's time and whether it met the deadline. */
export const snoozedSentence = (
  row: Pick<AssignmentListItem, "case_number">,
  result: { snoozed_until: string | null; at_deadline: boolean },
  now: Date = new Date(),
) =>
  result.snoozed_until
    ? `Snoozed Case ${row.case_number} until ${result.at_deadline ? "its deadline, " : ""}${formatSnoozeTime(result.snoozed_until, now)}.`
    : `Case ${row.case_number} is back in your work.`;

/**
 * Snoozes and unsnoozes the reader's `row`, said in a toast whose Undo does the other: unsnoozes, or
 * snoozes again until the time it had. The store moves the row between My work and the snoozed
 * list once the write's own change reaches it (ADR 0012); only the counts are read again, and the
 * lists too when the change does not arrive in time.
 */
export function useSnooze(
  row: Pick<WorkRow, "id" | "assignment_id" | "case_number" | "snoozed_until">,
) {
  const reads = {
    invalidates: [keys.waitingCount(), keys.snoozedCount()],
    unechoed: [keys.lists("assignments")],
  };
  const assignment_id = assignmentOf(row);
  const snooze = useUndoableWrite("snooze-assignment", {
    ...reads,
    scope: "snooze",
    undo: (_input, result) => ({
      title: snoozedSentence(row, result),
      revert: (send) => send("unsnooze-assignment", { assignment_id }),
    }),
  });
  const unsnooze = useUndoableWrite("unsnooze-assignment", {
    ...reads,
    scope: "snooze",
    undo: (_input, result) => {
      const until = row.snoozed_until;
      return {
        title: snoozedSentence(row, result),
        ...(until && new Date(until) > new Date()
          ? { revert: (send) => send("snooze-assignment", { assignment_id, until }) }
          : {}),
      };
    },
  });
  return {
    snooze: (at: Date) => snooze.mutateAsync({ assignment_id, until: at.toISOString() }),
    unsnooze: () => unsnooze.mutateAsync({ assignment_id }),
    pending: snooze.isPending || unsnooze.isPending,
    error: snooze.error ?? unsnooze.error,
  };
}
